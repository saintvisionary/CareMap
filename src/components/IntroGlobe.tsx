import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

// Opening shot, once per visit: the night side of the Earth from space,
// turning and falling toward the place the map opens on, then dissolving
// into the live map, which carries the same motion on down to street
// level. Tap or press any key to skip. Skipped entirely under reduced motion.

const DEG = Math.PI / 180;
const DURATION = 2.6; // seconds of flight before the handoff
const FADE = 0.7;

const vert = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vUv = uv;
    vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const earthFrag = /* glsl */ `
  uniform sampler2D night;
  uniform sampler2D day;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 lights = texture2D(night, vUv).rgb;
    vec3 land = texture2D(day, vUv).rgb;
    // moonlit land under warm city light, in CareMap's navy
    vec3 base = land * vec3(0.10, 0.14, 0.24);
    vec3 glow = pow(lights, vec3(1.6)) * vec3(1.25, 1.05, 0.8) * 1.6;
    float rim = pow(1.0 - max(dot(vN, vV), 0.0), 2.5);
    vec3 c = base + glow + vec3(0.25, 0.45, 1.0) * rim * 0.55;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const atmoFrag = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    // back faces: brightest against the planet's edge, nothing at the outer rim
    float i = pow(clamp(-dot(vN, vV) * 3.2, 0.0, 1.0), 1.8);
    gl_FragColor = vec4(vec3(0.3, 0.55, 1.0) * i * 0.9, i);
  }
`;

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Camera position looking straight down at lon/lat from `dist` (globe radius 1). */
function cameraAt(lon: number, lat: number, dist: number, out: THREE.Vector3) {
  const phi = (90 - lat) * DEG;
  const theta = (lon + 180) * DEG;
  return out.set(-Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)).multiplyScalar(dist);
}

export default function IntroGlobe({ to, onHandoff }: { to: [number, number]; onHandoff: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [fading, setFading] = useState(false);
  const [gone, setGone] = useState(false);
  const handed = useRef(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    try {
      sessionStorage.setItem("caremap:intro", "1");
    } catch {
      /* private mode: plays again next time, harmless */
    }
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const renderer = new THREE.WebGLRenderer({ antialias: !coarse, alpha: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, coarse ? 1.5 : 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.setClearColor("#05070d");
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, el.clientWidth / el.clientHeight, 0.01, 100);
    // Portrait screens: fit the globe to the width, not the height.
    const fit = () => {
      const aspect = el.clientWidth / el.clientHeight;
      camera.aspect = aspect;
      camera.fov = aspect < 1 ? (2 * Math.atan(Math.tan(18 * DEG) / aspect)) / DEG : 40;
      camera.updateProjectionMatrix();
    };
    fit();
    const portrait = el.clientWidth < el.clientHeight;
    const load = new THREE.TextureLoader();
    const base = import.meta.env.BASE_URL;
    const night = load.load(`${base}intro/night-2k.jpg`);
    const day = load.load(`${base}intro/day-2k.jpg`);
    for (const t of [night, day]) {
      t.colorSpace = THREE.NoColorSpace;
      t.anisotropy = 4;
    }
    const earth = new THREE.Mesh(
      new THREE.SphereGeometry(1, 96, 64),
      new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: earthFrag, uniforms: { night: { value: night }, day: { value: day } } })
    );
    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(1.06, 64, 48),
      new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: atmoFrag, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    // a sparse star field
    const starPos = new Float32Array(1800 * 3);
    for (let i = 0; i < 1800; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(30 + Math.random() * 20);
      starPos.set([v.x, v.y, v.z], i * 3);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: "#9fb4e8", size: 0.06, sizeAttenuation: true, transparent: true, opacity: 0.7 }));
    scene.add(earth, atmo, stars);

    // From over the Atlantic, wide, down onto the destination.
    const [lon, lat] = to;
    const from = portrait ? { lon: lon + 26, lat: lat - 10, dist: 3.4 } : { lon: lon + 48, lat: lat - 14, dist: 3.4 };
    const goal = { lon, lat, dist: 1.45 };
    const p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let raf = 0;
    const t0 = performance.now();

    const handoff = () => {
      if (handed.current) return;
      handed.current = true;
      setFading(true);
      onHandoff();
      window.setTimeout(() => setGone(true), FADE * 1000 + 50);
    };

    const frame = () => {
      const t = Math.min(1, (performance.now() - t0) / 1000 / DURATION);
      const e = ease(t);
      const cl = from.lon + (goal.lon - from.lon) * e;
      const ca = from.lat + (goal.lat - from.lat) * e;
      // fall faster at the end, like dropping out of orbit
      const cd = from.dist + (goal.dist - from.dist) * (e * e * (3 - 2 * e));
      cameraAt(cl, ca, cd, p);
      camera.position.copy(p);
      camera.up.copy(up);
      camera.lookAt(0, 0, 0);
      stars.rotation.y += 0.0004;
      renderer.render(scene, camera);
      if (t >= 1) handoff();
      raf = requestAnimationFrame(frame); // keeps drawing through the fade; cleanup stops it
    };
    raf = requestAnimationFrame(frame);

    const resize = () => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      fit();
    };
    const skip = () => handoff();
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", skip);
    el.addEventListener("pointerdown", skip);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", skip);
      el.removeEventListener("pointerdown", skip);
      renderer.dispose();
      for (const m of [earth, atmo]) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
      starGeo.dispose();
      night.dispose();
      day.dispose();
      renderer.domElement.remove();
    };
    // run once; `to` is the opening view and does not change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (gone) return null;
  return (
    <div
      ref={host}
      className="fixed inset-0 z-[60] cursor-pointer transition-opacity ease-out"
      style={{ opacity: fading ? 0 : 1, transitionDuration: `${FADE * 1000}ms` }}
      aria-hidden
    >
      <p className="pointer-events-none absolute inset-x-0 bottom-[max(24px,env(safe-area-inset-bottom))] text-center text-[12px] tracking-wide text-white/35">
        Tap to skip
      </p>
    </div>
  );
}
