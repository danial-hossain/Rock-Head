import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Hand model: procedural forearm + palm + 4 fingers (3 joints) + thumb (2 joints).
// Local frame: wrist at origin, fingers point +X, palm faces +Y, thumb on +Z side
// (this is a RIGHT hand). Curling a finger rotates it about Z towards +Y (the palm).
// ---------------------------------------------------------------------------

const SKIN_MAT = new THREE.MeshStandardMaterial({ color: '#c48a62', roughness: 0.62, emissive: '#3a1608', emissiveIntensity: 0.22 });
const NAIL_MAT = new THREE.MeshStandardMaterial({ color: '#efd5c6', roughness: 0.25 });
const KNUCKLE_X = 0.9;

const FINGERS = [
  { z: 0.3, len: [0.42, 0.3, 0.25], r: 0.095 }, // index
  { z: 0.1, len: [0.46, 0.33, 0.26], r: 0.1 }, // middle
  { z: -0.1, len: [0.42, 0.3, 0.24], r: 0.092 }, // ring
  { z: -0.3, len: [0.32, 0.23, 0.2], r: 0.08 }, // pinky
];
const THUMB_BASE = [0.3, 0.03, 0.4];
const THUMB_LEN = [0.4, 0.32];

// fingers: [index, middle, ring, pinky] curl 0 (open) .. 1 (closed); th = thumb mode
export const POSES = {
  0: { f: [1, 1, 1, 1], th: 'tuck' },
  1: { f: [0, 1, 1, 1], th: 'tuck' },
  2: { f: [0, 0, 1, 1], th: 'tuck' },
  3: { f: [0, 0, 0, 1], th: 'tuck' },
  4: { f: [0, 0, 0, 0], th: 'palm' },
  5: { f: [0, 0, 0, 0], th: 'open' },
  6: { f: [1, 1, 1, 1], th: 'out' },
};
const READY = { f: [0.9, 0.9, 0.9, 0.9], th: 'tuck' };
// thumb: [yaw (abduction), curl of base, curl of tip]. "tuck" lays the thumb over
// the curled fingers like a real fist (angles found with a forward-kinematics search).
const THUMB = {
  tuck: [0.55, 0.8, -0.2],
  palm: [1.15, 0.12, 0.1],
  open: [-0.45, 0.05, 0],
  out: [-1.15, -0.2, -0.1],
};

export function gestureFor(mode, v) {
  if (v === null || v === undefined) return READY;
  if (mode === 'rps') return POSES[{ R: 0, P: 5, S: 2 }[v]] ?? READY;
  return POSES[v] ?? READY;
}

const REST = 2.4; // wrist distance from centre while waiting
const PULL = 3.0; // wind-up
const BUMP = 1.05; // wrist distance when the fists touch (fist bump)
const HOLD = { cricket: 2.3, rps: 2.1 }; // wrist distance while showing the gesture
const PUMP_X = 1.6; // RPS: fists shake near the centre
const BASE_Y = 1.0;
const ROLL = 1.25; // roll the forearm so the palm faces the camera, thumb up

const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = (k) => 1 - (1 - k) ** 3;
const easeIn = (k) => k ** 2.2;

// tapered finger bone with a round joint at its base
function Seg({ len, r0, r1 }) {
  return (
    <>
      <mesh castShadow material={SKIN_MAT}>
        <sphereGeometry args={[r0, 14, 10]} />
      </mesh>
      <mesh castShadow material={SKIN_MAT} position={[len / 2, 0, 0]} rotation={[0, 0, -Math.PI / 2]}>
        <cylinderGeometry args={[r1, r0, len, 14, 1]} />
      </mesh>
    </>
  );
}

function Nail({ x, r }) {
  return (
    <mesh material={NAIL_MAT} position={[x, -r * 0.78, 0]} scale={[1.1, 0.28, 0.82]}>
      <sphereGeometry args={[r * 0.72, 12, 8]} />
    </mesh>
  );
}

function Finger({ def, rig, i }) {
  const [l1, l2, l3] = def.len;
  const r = def.r;
  const r1 = r * 0.93;
  const r2 = r * 0.86;
  const rt = r * 0.72;
  return (
    <group position={[KNUCKLE_X, 0, def.z]} ref={(g) => { rig.f[i][0] = g; }}>
      <Seg len={l1} r0={r * 1.04} r1={r1} />
      <group position={[l1, 0, 0]} ref={(g) => { rig.f[i][1] = g; }}>
        <Seg len={l2} r0={r1} r1={r2} />
        <group position={[l2, 0, 0]} ref={(g) => { rig.f[i][2] = g; }}>
          <Seg len={l3} r0={r2} r1={rt} />
          <mesh castShadow material={SKIN_MAT} position={[l3, 0, 0]}>
            <sphereGeometry args={[rt, 12, 10]} />
          </mesh>
          <Nail x={l3 * 0.66} r={r} />
        </group>
      </group>
    </group>
  );
}

function Blob({ p, s, r = 0.5 }) {
  return (
    <mesh castShadow receiveShadow material={SKIN_MAT} position={p} scale={s}>
      <sphereGeometry args={[r, 22, 16]} />
    </mesh>
  );
}

// mirror=true gives a LEFT hand (the local player), false a RIGHT hand (the opponent)
function Hand({ rig, sleeve, bracelet, mirror }) {
  return (
    <group
      ref={(g) => {
        rig.root = g;
        if (g) g.rotation.order = 'YXZ';
      }}
    >
      <group scale={[1, 1, mirror ? -1 : 1]}>
        {/* forearm: tapered, wider towards the elbow, with a sleeve cuff */}
        <mesh castShadow material={SKIN_MAT} position={[-1.7, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[1, 1, 0.92]}>
          <cylinderGeometry args={[0.43, 0.29, 3.4, 22]} />
        </mesh>
        <mesh castShadow position={[-3.0, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.6, 0.52, 2.2, 22]} />
          <meshStandardMaterial color={sleeve} roughness={0.95} />
        </mesh>
        {bracelet && (
          <mesh position={[-0.46, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
            <torusGeometry args={[0.33, 0.075, 10, 28]} />
            <meshStandardMaterial color="#141414" roughness={0.45} />
          </mesh>
        )}
        {/* palm: domed back of the hand, thenar and hypothenar pads */}
        <Blob p={[0.46, 0, 0]} s={[1, 0.27, 0.94]} />
        <Blob p={[0.26, 0.07, 0.3]} s={[1.25, 0.55, 0.9]} r={0.22} />
        <Blob p={[0.3, 0.06, -0.3]} s={[1.3, 0.5, 0.8]} r={0.18} />
        {FINGERS.map((def, i) => (
          <Finger key={i} def={def} rig={rig} i={i} />
        ))}
        {/* thumb: yaw (abduction) then curl, intrinsic order Y -> Z */}
        <group
          position={THUMB_BASE}
          ref={(g) => {
            rig.th[0] = g;
            if (g) g.rotation.order = 'YZX';
          }}
        >
          <Seg len={THUMB_LEN[0]} r0={0.125} r1={0.105} />
          <group position={[THUMB_LEN[0], 0, 0]} ref={(g) => { rig.th[1] = g; }}>
            <Seg len={THUMB_LEN[1]} r0={0.105} r1={0.088} />
            <mesh castShadow material={SKIN_MAT} position={[THUMB_LEN[1], 0, 0]}>
              <sphereGeometry args={[0.088, 12, 10]} />
            </mesh>
            <Nail x={THUMB_LEN[1] * 0.6} r={0.11} />
          </group>
        </group>
      </group>
    </group>
  );
}

function makeRig() {
  return { root: null, f: [[], [], [], []], th: [] };
}

// ---------------------------------------------------------------------------
// Rug, floor and a brick wall behind (like the street photos)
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
    tex.repeat.set(3.5, 2.5);
    tex.anisotropy = 4;
    return tex;
  }, []);
}

function useBrickTexture() {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#9c9a90'; // mortar
    g.fillRect(0, 0, 256, 256);
    const bh = 32;
    const bw = 64;
    for (let row = 0; row < 8; row++) {
      for (let col = -1; col < 5; col++) {
        const x = col * bw + (row % 2 ? bw / 2 : 0);
        const shade = 70 + Math.floor(Math.random() * 28);
        g.fillStyle = `rgb(${shade - 12},${shade + 8},${shade - 6})`; // dark greenish bricks
        g.fillRect(x + 2, row * bh + 2, bw - 4, bh - 4);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 3);
    return tex;
  }, []);
}

function Table() {
  const rug = useRugTexture();
  const brick = useBrickTexture();
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color="#b9b2a5" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0.6]} receiveShadow>
        <planeGeometry args={[16, 10]} />
        <meshStandardMaterial map={rug} roughness={1} />
      </mesh>
      <mesh position={[0, 3.5, -5.2]} receiveShadow>
        <planeGeometry args={[40, 9]} />
        <meshStandardMaterial map={brick} roughness={1} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Impact sparks when the fists bump
// ---------------------------------------------------------------------------
const SPARKS = 16;
function Impact({ impactRef }) {
  const refs = useRef([]);
  const dirs = useMemo(
    () => Array.from({ length: SPARKS }, (_, i) => {
      const a = (i / SPARKS) * Math.PI * 2 + Math.random() * 0.3;
      return new THREE.Vector3(Math.cos(a) * 0.5, Math.sin(a), Math.random() * 1.2 - 0.3).multiplyScalar(1.4 + Math.random() * 1.2);
    }),
    [],
  );
  useFrame(() => {
    const age = (performance.now() - impactRef.current) / 1000;
    refs.current.forEach((m, i) => {
      if (!m) return;
      if (age < 0 || age > 0.55) { m.visible = false; return; }
      m.visible = true;
      m.position.set(dirs[i].x * age, BASE_Y + dirs[i].y * age - 1.5 * age * age, dirs[i].z * age);
      m.scale.setScalar(Math.max(1 - age / 0.55, 0.01));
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
// Low side-on camera (like filming two people across a table); backs off on phones
// ---------------------------------------------------------------------------
function CameraRig() {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / size.height;
    const d = aspect < 0.7 ? 1.9 : aspect < 1.0 ? 1.55 : aspect < 1.4 ? 1.2 : 1;
    camera.position.set(0, 2.5 * d, 7.2 * d);
    camera.lookAt(0, 0.9, 0);
    camera.updateProjectionMatrix();
  }, [camera, size]);
  return null;
}

// ---------------------------------------------------------------------------
// The two hands + the reveal timelines
//   cricket (Head-Tail): one fist bump in the centre, rebound, then the number
//   rps: fists shake three times near the centre, then thrust out the gesture
// ---------------------------------------------------------------------------
const PUMP_T = 0.34; // seconds per RPS shake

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
    const rps = A.gmode === 'rps';
    const hold = rps ? HOLD.rps : HOLD.cricket;

    // sound / sparks
    if (t >= 0) {
      if (rps) {
        const n = Math.min(3, Math.floor(t / PUMP_T));
        if ((A.pumps ?? 0) < n) { A.pumps = n; onImpact?.('pump'); }
      } else if (t >= 0.62 && !A.impacted) {
        A.impacted = true;
        impactRef.current = now;
        onImpact?.('bump');
      }
    }

    for (let h = 0; h < 2; h++) {
      const rig = rigs[h];
      const c = cur.current[h];
      if (!rig.root) continue;

      let x;
      let y = 0;
      let pose = READY;
      let wob = 0;
      const g = gestureFor(A.gmode, A.picks?.[h]);

      if (t < 0) {
        // waiting: gentle hand-cricket shake
        const w = Math.sin(now / 170 + h * 1.3);
        wob = w * 0.1;
        y = Math.abs(w) * 0.09;
        c.x += (REST - c.x) * (1 - Math.exp(-dt * 12));
        x = c.x;
      } else if (rps) {
        const total = PUMP_T * 3;
        if (t < total) {
          const p = t / PUMP_T;
          const ph = p - Math.floor(p);
          x = lerp(c.x, PUMP_X, 1 - Math.exp(-dt * 12)); // glide to the shaking spot
          y = 0.42 * Math.sin(Math.PI * ph);
          wob = -0.25 * Math.sin(Math.PI * ph);
        } else {
          const k = Math.min(1, (t - total) / 0.35);
          x = lerp(PUMP_X, hold, easeOut(k));
          pose = g;
        }
        c.x = x;
      } else {
        if (t < 0.4) { x = lerp(REST, PULL, easeOut(t / 0.4)); }
        else if (t < 0.62) { x = lerp(PULL, BUMP, easeIn((t - 0.4) / 0.22)); }
        else if (t < 1.2) {
          x = lerp(BUMP, hold, easeOut((t - 0.62) / 0.58));
          if (t > 0.68) pose = g;
        } else { x = hold; pose = g; }
        y = t > 0.5 && t < 0.8 ? 0.04 : 0;
        c.x = x;
      }

      // fingers / thumb follow the target pose with a snappy damp
      const snap = t >= 0.6 && t < 1.6 ? 24 : 14;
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

      // h=0 is the local player (left hand, comes from the left); h=1 the opponent
      // (right hand, yawed 180 degrees, comes from the right). Roll turns the palm to the camera.
      const sgn = h === 0 ? 1 : -1;
      rig.root.position.set(sgn * -c.x, BASE_Y + y, 0);
      rig.root.rotation.set(sgn * ROLL, h === 0 ? 0 : Math.PI, wob);
    }
  });

  return (
    <group>
      <Hand rig={rigs[0]} sleeve="#2b3c63" bracelet={false} mirror />
      <Hand rig={rigs[1]} sleeve="#3a3a3f" bracelet mirror={false} />
      <Impact impactRef={impactRef} />
    </group>
  );
}

export default function HandsScene({ anim, onImpact }) {
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ fov: 42, near: 0.1, far: 90, position: [0, 2.5, 7.2] }}
      style={{ position: 'absolute', inset: 0 }}
      onCreated={({ gl, scene }) => {
        gl.setClearColor('#1a2233');
        scene.fog = new THREE.Fog('#1a2233', 22, 48);
      }}
    >
      <CameraRig />
      <ambientLight intensity={0.8} />
      <hemisphereLight args={['#fff4e5', '#6b5a48', 0.55]} />
      <directionalLight
        position={[-3, 7, 6]}
        intensity={1.5}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
      />
      <Table />
      <Hands anim={anim} onImpact={onImpact} />
    </Canvas>
  );
}
