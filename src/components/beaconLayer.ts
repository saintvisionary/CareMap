import * as maplibregl from "maplibre-gl";
import * as THREE from "three";

// Three.js drawn inside MapLibre as a custom layer: every place in the
// current results gets a soft column of light in its marker color, rising
// from a pulsing ring on the ground. The selected place's beam stands taller
// and brighter. Everything is sized in screen pixels, so beams look the same
// at every zoom, and the map's own camera drives the three.js camera, so the
// beams pitch and rotate with the map. The DOM markers stay on top for
// clicks; this layer only adds light.

export interface Beacon {
  id: string;
  lng: number;
  lat: number;
  color: string;
}

const MAX = 400;
const EARTH = 40075016.686;

const columnVert = /* glsl */ `
  attribute vec3 iColor;
  attribute vec3 iMeta; // x active, y seed, z born (seconds)
  uniform float uTime;
  varying vec3 vColor;
  varying float vH;
  varying float vActive;
  varying float vSeed;
  void main() {
    float grow = smoothstep(0.0, 0.9, uTime - iMeta.z - iMeta.y * 0.35);
    float tall = 1.0;
    vec3 p = position;
    p.z *= grow * tall;
    vColor = iColor;
    vH = position.z;
    vActive = iMeta.x;
    vSeed = iMeta.y;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
  }
`;

const columnFrag = /* glsl */ `
  uniform float uTime;
  varying vec3 vColor;
  varying float vH;
  varying float vActive;
  varying float vSeed;
  void main() {
    float fade = pow(1.0 - vH, 1.6);
    float shimmer = 0.75 + 0.25 * sin(vH * 14.0 - uTime * 3.0 + vSeed * 30.0);
    float a = fade * shimmer * mix(0.5, 0.95, vActive);
    gl_FragColor = vec4(vColor * a, a);
  }
`;

const ringVert = /* glsl */ `
  attribute vec3 iColor;
  attribute vec3 iMeta;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vActive;
  varying float vSeed;
  varying float vBorn;
  void main() {
    vUv = uv;
    vColor = iColor;
    vActive = iMeta.x;
    vSeed = iMeta.y;
    vBorn = iMeta.z;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const ringFrag = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vActive;
  varying float vSeed;
  varying float vBorn;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    float speed = mix(0.45, 0.8, vActive);
    float ph = fract((uTime - vBorn) * speed + vSeed);
    float ring = exp(-pow((r - ph) / 0.07, 2.0)) * (1.0 - ph);
    float core = exp(-r * r / 0.02) * 0.6;
    float a = (ring * mix(0.5, 1.0, vActive) + core) * smoothstep(0.0, 0.6, uTime - vBorn);
    if (r > 1.0) discard;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

export class BeaconLayer implements maplibregl.CustomLayerInterface {
  id = "caremap-beacons";
  type = "custom" as const;
  renderingMode = "3d" as const;

  private map!: maplibregl.Map;
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private columns: THREE.InstancedMesh;
  private rings: THREE.InstancedMesh;
  private colorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private metaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private uniforms = { uTime: { value: 0 } };
  private origin = maplibregl.MercatorCoordinate.fromLngLat([-96, 38]);
  private beacons: Beacon[] = [];
  private born = new Map<string, number>();
  private active: string | null = null;
  private clock = new THREE.Clock();
  private still: boolean;

  constructor() {
    this.still = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Unit beam, 1 px across and 1 px tall, standing on z = 0.
    const col = new THREE.CylinderGeometry(0.5, 0.5, 1, 18, 1, true);
    col.rotateX(Math.PI / 2);
    col.translate(0, 0, 0.5);
    col.setAttribute("iColor", this.colorAttr);
    col.setAttribute("iMeta", this.metaAttr);
    const ring = new THREE.PlaneGeometry(1, 1);
    ring.setAttribute("iColor", this.colorAttr);
    ring.setAttribute("iMeta", this.metaAttr);
    const additive = {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor, // additive: light on a dark map
      uniforms: this.uniforms,
    };
    this.columns = new THREE.InstancedMesh(col, new THREE.ShaderMaterial({ vertexShader: columnVert, fragmentShader: columnFrag, side: THREE.DoubleSide, ...additive }), MAX);
    this.rings = new THREE.InstancedMesh(ring, new THREE.ShaderMaterial({ vertexShader: ringVert, fragmentShader: ringFrag, ...additive }), MAX);
    for (const m of [this.columns, this.rings]) {
      m.frustumCulled = false;
      m.count = 0;
      this.scene.add(m);
    }
    this.rings.renderOrder = -1;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
  }

  onRemove() {
    this.columns.geometry.dispose();
    this.rings.geometry.dispose();
    (this.columns.material as THREE.Material).dispose();
    (this.rings.material as THREE.Material).dispose();
  }

  setBeacons(beacons: Beacon[]) {
    const now = this.clock.getElapsedTime();
    this.beacons = beacons.slice(0, MAX);
    if (this.beacons.length) {
      const lng = this.beacons.reduce((s, b) => s + b.lng, 0) / this.beacons.length;
      const lat = this.beacons.reduce((s, b) => s + b.lat, 0) / this.beacons.length;
      this.origin = maplibregl.MercatorCoordinate.fromLngLat([lng, lat]);
    }
    const c = new THREE.Color();
    this.beacons.forEach((b, i) => {
      c.set(b.color);
      this.colorAttr.setXYZ(i, c.r, c.g, c.b);
      // places already showing keep their beam; new ones rise in turn
      let born = this.born.get(b.id);
      if (born === undefined) this.born.set(b.id, (born = now + Math.min(i, 30) * 0.04));
      this.metaAttr.setXYZ(i, b.id === this.active ? 1 : 0, ((i * 0.618) % 1), born);
    });
    const keep = new Set(this.beacons.map((b) => b.id));
    for (const id of this.born.keys()) if (!keep.has(id)) this.born.delete(id);
    this.colorAttr.needsUpdate = true;
    this.metaAttr.needsUpdate = true;
    this.columns.count = this.rings.count = this.beacons.length;
    this.map?.triggerRepaint();
  }

  setActive(id: string | null) {
    this.active = id;
    this.beacons.forEach((b, i) => this.metaAttr.setX(i, b.id === id ? 1 : 0));
    this.metaAttr.needsUpdate = true;
    this.map?.triggerRepaint();
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: maplibregl.CustomRenderMethodInput) {
    if (!this.beacons.length) return;
    // Screen pixels in mercator units at the map's centre latitude.
    const lat = this.map.getCenter().lat;
    const mpp = (EARTH * Math.cos((lat * Math.PI) / 180)) / (512 * Math.pow(2, this.map.getZoom()));
    const unit = this.origin.meterInMercatorCoordinateUnits() * mpp;

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    this.beacons.forEach((b, i) => {
      const mc = maplibregl.MercatorCoordinate.fromLngLat([b.lng, b.lat]);
      p.set((mc.x - this.origin.x) / unit, -(mc.y - this.origin.y) / unit, 0);
      const act = b.id === this.active;
      s.set(act ? 10 : 7, act ? 10 : 7, act ? 120 : 78);
      this.columns.setMatrixAt(i, m.compose(p, q, s));
      const r = act ? 120 : 76;
      this.rings.setMatrixAt(i, m.compose(p, q, s.set(r, r, 1)));
    });
    this.columns.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;

    // Local frame: origin at the results' centre, x east, y north, z up,
    // one unit per screen pixel.
    const local = new THREE.Matrix4()
      .makeTranslation(this.origin.x, this.origin.y, this.origin.z)
      .scale(new THREE.Vector3(unit, -unit, unit));
    this.camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(local);

    this.uniforms.uTime.value = this.still ? 2 : this.clock.getElapsedTime();
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
    if (!this.still) this.map.triggerRepaint();
  }
}
