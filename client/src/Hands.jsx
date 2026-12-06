import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Hand model: procedural forearm + palm + 4 fingers (3 joints) + thumb (2 joints).
// Local frame: wrist at origin, fingers point +X, palm faces +Y, thumb on +Z side
// (this is a RIGHT hand). Curling a finger rotates it about Z towards +Y (the palm).
// ---------------------------------------------------------------------------

const SKIN = '#c58a62';
const NAIL = '#ecd2c0';
const KNUCKLE_X = 0.9;

const FINGERS = [
  { z: 0.3, len: [0.42, 0.3, 0.25], r: 0.095 }, // index
  { z: 0.1, len: [0.46, 0.33, 0.26], r: 0.1 }, // middle
  { z: -0.1, len: [0.42, 0.3, 0.24], r: 0.092 }, // ring
  { z: -0.3, len: [0.32, 0.23, 0.2], r: 0.08 }, // pinky
];

// fingers: [index, middle, ring, pinky] curl 0 (open) .. 1 (closed); th = thumb mode
export const POSES = {
  0: { f: [1, 1, 1, 1], th: 'tuck' },
  1: { f: [0, 1, 1, 1], th: 'tuck' },
  2: { f: [0, 0, 1, 1], th: 'tuck' },
  3: { f: [0, 0, 0, 1], th: 'tuck' },
  4: { f: [0, 0, 0, 0], th: 'tuck' },
  5: { f: [0, 0, 0, 0], th: 'open' },
  6: { f: [1, 1, 1, 1], th: 'out' },
};
const READY = { f: [0.85, 0.85, 0.85, 0.85], th: 'tuck' };
// thumb: [yaw (abduction), curl of base, curl of tip]
const THUMB = { tuck: [0.75, 0.85, 0.7], open: [-0.5, 0.05, 0], out: [-1.05, -0.1, -0.05] };

export function gestureFor(mode, v) {
  if (v === null || v === undefined) return READY;
  if (mode === 'rps') return POSES[{ R: 0, P: 5, S: 2 }[v]] ?? READY;
  return POSES[v] ?? READY;
}

const REST = 2.55; // wrist distance from centre while waiting
const PULL = 3.0; // wind-up
const CLASH = 1.0; // wrist distance when the fists touch
const HOLD = 2.3; // wrist distance while showing the gesture
const BASE_Y = 0.55;
const TILT = 0.42; // tilt palm towards the camera so the fingers can be counted

const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = (k) => 1 - (1 - k) ** 3;
const easeIn = (k) => k ** 2.2;

function Segment({ len, r }) {
  return (
    <mesh castShadow position={[len / 2, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
      <capsuleGeometry args={[r, Math.max(len - r * 1.2, 0.01), 6, 12]} />
      <meshStandardMaterial color={SKIN} roughness={0.78} />
    </mesh>
  );
}

function Nail({ x, r }) {
  return (
    <mesh position={[x, -r * 0.62, 0]} scale={[1, 0.35, 0.85]}>
      <sphereGeometry args={[r * 0.62, 10, 8]} />
      <meshStandardMaterial color={NAIL} roughness={0.4} />
    </mesh>
  );
}

function Finger({ def, rig, i }) {
  const [l1, l2, l3] = def.len;
  const r = def.r;
  return (
    <group position={[KNUCKLE_X, 0, def.z]} ref={(g) => { rig.f[i][0] = g; }}>
      <Segment len={l1} r={r} />
      <group position={[l1, 0, 0]} ref={(g) => { rig.f[i][1] = g; }}>
        <Segment len={l2} r={r * 0.93} />
        <group position={[l2, 0, 0]} ref={(g) => { rig.f[i][2] = g; }}>
          <Segment len={l3} r={r * 0.86} />
          <Nail x={l3 * 0.7} r={r} />
        </group>
      </group>
    </group>
  );
}

function Hand({ rig, sleeve, bracelet }) {
  return (
    <group
      ref={(g) => {
        rig.root = g;
        if (g) g.rotation.order = 'YXZ';
      }}
    >
      {/* forearm (tapered) + sleeve cuff + optional bead bracelet */}
      <mesh castShadow position={[-1.7, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.43, 0.3, 3.4, 20]} />
        <meshStandardMaterial color={SKIN} roughness={0.8} />
      </mesh>
      <mesh castShadow position={[-3.0, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.6, 0.52, 2.2, 20]} />
        <meshStandardMaterial color={sleeve} roughness={0.95} />
      </mesh>
      {bracelet && (
        <mesh position={[-0.42, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
          <torusGeometry args={[0.34, 0.075, 10, 28]} />
          <meshStandardMaterial color="#141414" roughness={0.5} />
        </mesh>
      )}
      {/* palm */}
      <mesh castShadow position={[0.46, 0, 0]} scale={[1, 0.26, 0.94]}>
        <sphereGeometry args={[0.5, 22, 16]} />
        <meshStandardMaterial color={SKIN} roughness={0.78} />
      </mesh>
      {FINGERS.map((def, i) => (
        <Finger key={i} def={def} rig={rig} i={i} />
      ))}
      {/* thumb: yaw (abduction) then curl, intrinsic order Y -> Z */}
      <group
        position={[0.2, 0.02, 0.4]}
        ref={(g) => {
          rig.th[0] = g;
          if (g) g.rotation.order = 'YZX';
        }}
      >
        <Segment len={0.34} r={0.115} />
        <group position={[0.34, 0, 0]} ref={(g) => { rig.th[1] = g; }}>
          <Segment len={0.28} r={0.1} />
          <Nail x={0.2} r={0.11} />
        </group>
      </group>
    </group>
  );
}

function makeRig() {
  return { root: null, f: [[], [], [], []], th: [] };
}

// ---------------------------------------------------------------------------
// Rug + table
// ---------------------------------------------------------------------------
function useRugTexture() {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    g.fillStyle = '#d6b387';
    g.fillRect(0, 0, 512, 512);
    const step = 128;
    for (let y = 0; y < 512; y += step) {
      for (let x = 0; x < 512; x += step) {
        const cx = x + step / 2;
        const cy = y + step / 2;
        const diamond = (r, fill, stroke, w = 3) => {
          g.beginPath();
          g.moveTo(cx, cy - r); g.lineTo(cx + r, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r, cy);
          g.closePath();
          if (fill) { g.fillStyle = fill; g.fill(); }
          if (stroke) { g.strokeStyle = stroke; g.lineWidth = w; g.stroke(); }
        };
        diamond(56, '#c79a68', '#6a3d22', 4);
        diamond(38, '#a8653a', '#4e2a15', 3);
        diamond(18, '#e8cfa0', '#4e2a15', 2);
        g.fillStyle = '#6a3d22';
        for (const [dx, dy] of [[0, 0], [step, 0], [0, step], [step, step]]) {
          g.beginPath(); g.arc(x + dx, y + dy, 6, 0, Math.PI * 2); g.fill();
        }
      }
    }
    g.strokeStyle = '#6a3d22'; g.lineWidth = 6; g.strokeRect(0, 0, 512, 512);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 2);
    tex.anisotropy = 4;
    return tex;
  }, []);
}

function Table() {
  const rug = useRugTexture();
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[40, 40]} />
        <meshStandardMaterial color="#b9b2a5" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <planeGeometry args={[12, 8]} />
        <meshStandardMaterial map={rug} roughness={1} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Impact sparks when the hands clash
// ---------------------------------------------------------------------------
const SPARKS = 16;
function Impact({ impactRef }) {
  const refs = useRef([]);
  const dirs = useMemo(
    () => Array.from({ length: SPARKS }, (_, i) => {
      const a = (i / SPARKS) * Math.PI * 2 + Math.random() * 0.3;
      return new THREE.Vector3(Math.cos(a), 0.6 + Math.random() * 0.8, Math.sin(a) * 0.8).multiplyScalar(1.6 + Math.random() * 1.2);
    }),
    [],
  );
  useFrame(() => {
    const age = (performance.now() - impactRef.current) / 1000;
    refs.current.forEach((m, i) => {
      if (!m) return;
      if (age < 0 || age > 0.6) { m.visible = false; return; }
      m.visible = true;
      m.position.set(dirs[i].x * age, BASE_Y + dirs[i].y * age - 3 * age * age, dirs[i].z * age);
      const s = 0.07 * (1 - age / 0.6);
      m.scale.setScalar(Math.max(s, 0.001) / 0.07);
    });
  });
  return (
    <group>
      {dirs.map((_, i) => (
        <mesh key={i} ref={(m) => { refs.current[i] = m; }} visible={false}>
          <sphereGeometry args={[0.07, 6, 6]} />
          <meshBasicMaterial color="#ffd36b" />
        </mesh>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Camera that adapts to portrait phones
// ---------------------------------------------------------------------------
function CameraRig() {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / size.height;
    const d = aspect < 0.7 ? 1.95 : aspect < 1.0 ? 1.6 : aspect < 1.4 ? 1.25 : 1;
    camera.position.set(0, 5.4 * d, 4.4 * d);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }, [camera, size]);
  return null;
}

// ---------------------------------------------------------------------------
// The two hands + the clash/reveal timeline
// ---------------------------------------------------------------------------
function Hands({ anim, onImpact }) {
  const rigs = useMemo(() => [makeRig(), makeRig()], []);
  const impactRef = useRef(-1e9);
  const cur = useRef(
    [0, 1].map(() => ({ x: REST, f: [...READY.f], th: [...THUMB.tuck] })),
  );

  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    const now = performance.now();
    const A = anim.current;
    const t = A.mode === 'reveal' ? (now - A.start) / 1000 : -1;

    if (t >= 0.7 && !A.impacted) {
      A.impacted = true;
      impactRef.current = now;
      onImpact?.();
    }

    for (let h = 0; h < 2; h++) {
      const rig = rigs[h];
      const c = cur.current[h];
      if (!rig.root) continue;

      let x;
      let pose = READY;
      let wob = 0;
      let lift = 0;
      if (t < 0) {
        // waiting: gentle hand-cricket shake
        const w = Math.sin(now / 170 + h * 1.3);
        wob = w * 0.12;
        lift = Math.abs(w) * 0.09;
        c.x += (REST - c.x) * (1 - Math.exp(-dt * 12));
        x = c.x;
      } else {
        const g = gestureFor(A.gmode, A.picks?.[h]);
        if (t < 0.45) { x = lerp(REST, PULL, easeOut(t / 0.45)); }
        else if (t < 0.7) { x = lerp(PULL, CLASH, easeIn((t - 0.45) / 0.25)); }
        else if (t < 1.3) {
          x = lerp(CLASH, HOLD, easeOut((t - 0.7) / 0.6));
          if (t > 0.76) pose = g;
        } else { x = HOLD; pose = g; }
        if (t >= 1.3) pose = g;
        lift = t > 0.6 && t < 0.9 ? 0.05 : 0;
        c.x = x;
      }

      // fingers / thumb follow the target pose with a snappy damp
      const snap = t >= 0.7 && t < 1.4 ? 24 : 14;
      const a = 1 - Math.exp(-dt * snap);
      const thT = THUMB[pose.th];
      for (let i = 0; i < 4; i++) c.f[i] += (pose.f[i] - c.f[i]) * a;
      for (let j = 0; j < 3; j++) c.th[j] += (thT[j] - c.th[j]) * a;

      for (let i = 0; i < 4; i++) {
        const k = c.f[i];
        const j = rig.f[i];
        if (j[0]) j[0].rotation.z = 0.05 + k * 1.35;
        if (j[1]) j[1].rotation.z = 0.05 + k * 1.75;
        if (j[2]) j[2].rotation.z = 0.03 + k * 1.15;
      }
      if (rig.th[0]) { rig.th[0].rotation.y = c.th[0]; rig.th[0].rotation.z = c.th[1]; }
      if (rig.th[1]) rig.th[1].rotation.z = c.th[2];

      const sgn = h === 0 ? 1 : -1;
      rig.root.position.set(sgn * -c.x, BASE_Y + lift, 0);
      rig.root.rotation.set(TILT * sgn, h === 0 ? 0.0 : Math.PI, wob);
    }
  });

  return (
    <group>
      <Hand rig={rigs[0]} sleeve="#2b3c63" bracelet={false} />
      <Hand rig={rigs[1]} sleeve="#3a3a3f" bracelet />
      <Impact impactRef={impactRef} />
    </group>
  );
}

export default function HandsScene({ anim, onImpact }) {
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ fov: 45, near: 0.1, far: 80, position: [0, 5.4, 4.4] }}
      style={{ position: 'absolute', inset: 0 }}
      onCreated={({ gl, scene }) => {
        gl.setClearColor('#1a2233');
        scene.fog = new THREE.Fog('#1a2233', 14, 30);
      }}
    >
      <CameraRig />
      <ambientLight intensity={0.85} />
      <hemisphereLight args={['#fff4e5', '#6b5a48', 0.5]} />
      <directionalLight
        position={[3, 7, 4]}
        intensity={1.5}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-6}
        shadow-camera-right={6}
        shadow-camera-top={6}
        shadow-camera-bottom={-6}
      />
      <Table />
      <Hands anim={anim} onImpact={onImpact} />
    </Canvas>
  );
}
