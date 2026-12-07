import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

// ---------------------------------------------------------------------------
// Real human hand: the anatomically modelled, skinned WebXR "generic-hand" mesh
// (left.glb / right.glb, MIT, from @webxr-input-profiles/assets) with a 25-joint
// skeleton. All finger poses are made with our own forward kinematics on that
// skeleton, so the same mesh can make a fist, a number or rock / paper / scissors.
// ---------------------------------------------------------------------------

const S = 8.6; // model metres -> scene units (hand ~1.6 units long)
const FINGER_NAMES = ['index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'];
const FINGER_CHAIN = ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'];
const FINGER_CHAINS = FINGER_NAMES.map((fn) => FINGER_CHAIN.slice(1).map((s) => `${fn}-${s}`));
const FINGER_SPREADS = [0.28, 0.08, -0.12, -0.3];
const THUMB_CHAIN = ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'];
const FLEX = -1; // sign of a flexion (towards the palm) about a joint's local X axis

function detectMobile() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(pointer: coarse)')?.matches ||
    Math.min(window.innerWidth, window.innerHeight) < 768 ||
    (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4),
  );
}

// curl per finger [index, middle, ring, pinky] 0 = straight .. 1 = fully closed
// spread: sideways spread of the straight fingers; th = thumb pose name
export const POSES = {
  0: { f: [1, 1, 1, 1], th: 'tuck', sp: 0 },
  1: { f: [0, 1, 1, 1], th: 'tuck', sp: 0 },
  2: { f: [0, 0, 1, 1], th: 'tuck', sp: 0.55 },
  3: { f: [0, 0, 0, 1], th: 'tuck', sp: 0.35 },
  4: { f: [0, 0, 0, 0], th: 'palm', sp: 0.3 },
  5: { f: [0, 0, 0, 0], th: 'open', sp: 0.35 },
  6: { f: [1, 1, 1, 1], th: 'up', sp: 0 },
};
const FIST = POSES[0];
const FLAT = { f: [0.04, 0.04, 0.04, 0.04], th: 'flat', sp: 0.08 }; // relaxed open palm (RPS base hand)

// thumb: [swing across the palm, metacarpal flex, proximal flex, distal flex]
const THUMB = {
  tuck: [0.62, 0.35, 0.95, 0.55], // wrapped over the curled index and middle finger
  palm: [0.9, 0.55, 0.9, 0.6], // folded into the palm (number 4)
  open: [-0.25, 0, 0.05, 0.05], // spread out
  flat: [0.05, 0.05, 0.1, 0.1],
  up: [-0.35, -0.15, -0.15, -0.1], // thumbs-up (number 6)
};

export function gestureFor(mode, v) {
  if (v === null || v === undefined) return FIST;
  if (mode === 'rps') return POSES[{ R: 0, P: 5, S: 2 }[v]] ?? FIST;
  return POSES[v] ?? FIST;
}

// ---------------------------------------------------------------------------
// Shared materials & geometries (reused across all arms/nails/sparks)
// ---------------------------------------------------------------------------
function makeSkin(mobile, opts = {}) {
  if (mobile) {
    return new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.02,
      ...opts,
    });
  }
  return new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.52,
    sheen: 0.6,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color('#ffb59a'),
    clearcoat: 0.08,
    clearcoatRoughness: 0.6,
    ...opts,
  });
}

const NAIL_MAT_DESKTOP = new THREE.MeshPhysicalMaterial({ color: '#e9c4b2', roughness: 0.22, clearcoat: 0.8, clearcoatRoughness: 0.15 });
const NAIL_MAT_MOBILE = new THREE.MeshStandardMaterial({ color: '#e9c4b2', roughness: 0.28 });
const WATCH_MAT = new THREE.MeshStandardMaterial({ color: '#121212', roughness: 0.4, metalness: 0.3 });
const SPARK_GEO = new THREE.SphereGeometry(0.05, 6, 6);
const SPARK_MAT = new THREE.MeshBasicMaterial({ color: '#ffd36b' });

const geomsCache = new Map();
function getSharedGeoms(mobile) {
  const key = mobile ? 'm' : 'd';
  let g = geomsCache.get(key);
  if (!g) {
    const seg = mobile ? 14 : 28;
    g = {
      nail: new THREE.SphereGeometry(1, mobile ? 8 : 14, mobile ? 6 : 8),
      forearm: new THREE.CylinderGeometry(0.37, 0.25, 3.2, seg, 1, true),
      wrist: new THREE.SphereGeometry(0.25, mobile ? 10 : 20, mobile ? 8 : 14),
      watch: new THREE.TorusGeometry(0.28, 0.055, mobile ? 6 : 10, mobile ? 16 : 32),
      sleeve: new THREE.CylinderGeometry(0.55, 0.47, 2.2, seg),
    };
    geomsCache.set(key, g);
  }
  return g;
}

const sleeveMats = new Map();
function getSleeveMat(color) {
  let m = sleeveMats.get(color);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: 0.95 });
    sleeveMats.set(color, m);
  }
  return m;
}

const v3 = () => new THREE.Vector3();

// Preallocated scratch math objects for zero-allocation useFrame
const _q = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _pivot = new THREE.Vector3();
const _thumbPivot = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();

const _phFw = new THREE.Vector3();
const _phPw = new THREE.Vector3();
const _phTw = new THREE.Vector3();
const _phTmp = new THREE.Vector3();
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();

const _armFw = new THREE.Vector3();
const _armPw = new THREE.Vector3();
const _armSide = new THREE.Vector3();
const _armM = new THREE.Matrix4();

const _handF = new THREE.Vector3();
const _handFw = new THREE.Vector3();
const _handBaseAt = new THREE.Vector3();
const _handGestAt = new THREE.Vector3();

// Prepares one cloned hand: finds its bones, rest pose, hand frame, skin colours and nails
function buildHand(gltf, skinTone, mobile) {
  const root = cloneSkinned(gltf.scene);
  root.updateMatrixWorld(true);
  const bones = {};
  let mesh = null;
  root.traverse((o) => {
    if (o.isBone || (o.name && o.name.includes('-'))) bones[o.name] = o;
    if (o.isSkinnedMesh) mesh = o;
  });
  const arm = bones.wrist.parent; // every joint is a direct child of the Armature
  const rest = {};
  for (const [n, b] of Object.entries(bones)) rest[n] = { p: b.position.clone(), q: b.quaternion.clone() };
  const boneKeys = Object.keys(rest);
  const P = (n) => rest[n].p;

  // hand frame in armature space: forward (wrist -> middle knuckle), thumb side, palm normal
  const F = v3().subVectors(P('middle-finger-phalanx-proximal'), P('wrist')).normalize();
  const T = v3().subVectors(P('index-finger-metacarpal'), P('pinky-finger-metacarpal'));
  T.addScaledVector(F, -T.dot(F)).normalize();
  // palm side = where a fingertip goes when the finger flexes
  const tip0 = P('middle-finger-tip').clone();
  const tmp = { pos: {}, quat: {} };
  for (const n of boneKeys) { tmp.pos[n] = rest[n].p.clone(); tmp.quat[n] = rest[n].q.clone(); }
  flexChain(tmp, ['middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip'], [0, 0.6], 0);
  const Pn = v3().subVectors(tmp.pos['middle-finger-tip'], tip0);
  Pn.addScaledVector(F, -Pn.dot(F)).addScaledVector(T, -Pn.dot(T)).normalize();
  const hand = (v3().crossVectors(Pn, F).dot(T) > 0) ? 1 : -1; // handedness of (F, T, P)

  // vertex colours: palm lighter and pinker, back of the hand a bit darker, fingertips rosy
  const base = new THREE.Color(skinTone);
  const palmC = base.clone().lerp(new THREE.Color('#f2b9a0'), 0.38);
  const backC = base.clone().multiplyScalar(0.9);
  const tipC = base.clone().lerp(new THREE.Color('#e7897a'), 0.3);
  const g = mesh.geometry = mesh.geometry.clone();
  const pos = g.attributes.position;
  if (!g.attributes.normal) g.computeVertexNormals();
  const nor = g.attributes.normal;
  const si = g.attributes.skinIndex;
  const sw = g.attributes.skinWeight;
  const tipJoints = new Set();
  mesh.skeleton.bones.forEach((b, i) => { if (/distal|tip/.test(b.name)) tipJoints.add(i); });
  const cols = new Float32Array(pos.count * 3);
  const n = v3();
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(nor, i);
    const side = n.dot(Pn); // +1 palm, -1 back
    c.copy(backC).lerp(palmC, THREE.MathUtils.smoothstep(side, -0.35, 0.65));
    let tipW = 0;
    for (let k = 0; k < 4; k++) if (tipJoints.has(si.getComponent(i, k))) tipW += sw.getComponent(i, k);
    c.lerp(tipC, tipW * 0.55);
    cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  mesh.material = makeSkin(mobile);
  mesh.castShadow = !mobile;
  mesh.receiveShadow = !mobile;
  mesh.frustumCulled = false;

  // finger nails: flattened discs riding on the back of each distal bone
  const nails = [];
  const nailGeo = getSharedGeoms(mobile).nail;
  const nailMat = mobile ? NAIL_MAT_MOBILE : NAIL_MAT_DESKTOP;
  const nailDefs = [['thumb-phalanx-distal', 'thumb-tip', 0.0105], ...FINGER_NAMES.map((f, i) => [`${f}-phalanx-distal`, `${f}-tip`, [0.0085, 0.009, 0.0085, 0.0072][i]])];
  for (const [bn, tn, w] of nailDefs) {
    const along = v3().subVectors(P(tn), P(bn));
    const len = along.length();
    const dir = along.clone().normalize();
    const up = Pn.clone().negate().addScaledVector(dir, Pn.dot(dir)).normalize(); // dorsal
    const side = v3().crossVectors(dir, up).normalize();
    const restQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(dir, up, side));
    const offset = P(bn).clone().addScaledVector(dir, len * 0.62).addScaledVector(up, w * 0.62).sub(P(bn));
    const inv = rest[bn].q.clone().invert();
    const m = new THREE.Mesh(nailGeo, nailMat);
    m.scale.set(len * 0.5, w * 0.16, w * 0.72);
    arm.add(m);
    nails.push({ m, bone: bn, offL: offset.applyQuaternion(inv), qL: inv.clone().multiply(restQ) });
  }

  // armature space -> scene space of the hand root
  arm.updateMatrixWorld(true);
  const armM = arm.matrixWorld.clone(); // root is at identity here
  const armQ = new THREE.Quaternion();
  armM.decompose(v3(), armQ, v3());
  const Fw = F.clone().applyQuaternion(armQ);
  const Tw = T.clone().applyQuaternion(armQ);
  const Pw = Pn.clone().applyQuaternion(armQ);
  const wristW = P('wrist').clone().applyMatrix4(armM);
  // most forward point of a fist (for the bump distance), in model metres from the wrist
  const fist = { pos: {}, quat: {} };
  for (const k of boneKeys) { fist.pos[k] = rest[k].p.clone(); fist.quat[k] = rest[k].q.clone(); }
  applyPose(fist, rest, boneKeys, FIST.f, THUMB.tuck, 0, Pn, F);
  let reach = 0;
  for (const k of boneKeys) reach = Math.max(reach, v3().subVectors(fist.pos[k], P('wrist')).dot(F));

  return {
    root, bones, rest, boneKeys, arm, nails, F: Fw, T: Tw, P: Pw, Pa: Pn, Fa: F, hand, wristW, reach: reach + 0.012,
    cur: { f: [...FIST.f], th: [...THUMB.tuck], sp: 0 },
  };
}

// rotate joint chain[k] (and everything after it) about its local X by ang[k]
function flexChain(st, chain, ang, spread, spreadAxis) {
  for (let k = 0; k < chain.length - 1; k++) {
    const a = ang[k] ?? 0;
    if (!a && !(k === 0 && spread)) continue;
    _pivot.copy(st.pos[chain[k]]);
    if (k === 0 && spread) {
      _q.setFromAxisAngle(spreadAxis, spread);
      for (let j = k; j < chain.length; j++) rotJoint(st, chain[j], _pivot, _q);
    }
    if (a) {
      _a.set(1, 0, 0).applyQuaternion(st.quat[chain[k]]);
      _q.setFromAxisAngle(_a, FLEX * a);
      for (let j = k; j < chain.length; j++) rotJoint(st, chain[j], _pivot, _q);
    }
  }
}
function rotJoint(st, name, pivot, q) {
  st.pos[name].sub(pivot).applyQuaternion(q).add(pivot);
  st.quat[name].premultiply(q);
}

const _ang3 = [0, 0, 0];
const _thumbAng3 = [0, 0, 0];

// fills st (pos/quat per joint, armature space) for a pose (zero allocations)
function applyPose(st, rest, boneKeys, f, th, sp, Pn, F) {
  for (let i = 0; i < boneKeys.length; i++) {
    const k = boneKeys[i];
    st.pos[k].copy(rest[k].p);
    st.quat[k].copy(rest[k].q);
  }
  for (let i = 0; i < 4; i++) {
    const c = f[i];
    _ang3[0] = c * 1.45;
    _ang3[1] = c * 1.75;
    _ang3[2] = c * 1.15;
    const spr = (1 - c) * sp * FINGER_SPREADS[i];
    flexChain(st, FINGER_CHAINS[i], _ang3, spr, Pn);
  }
  // thumb: swing across the palm about an axis along the hand, then flex its joints
  _thumbPivot.copy(st.pos[THUMB_CHAIN[0]]);
  _vA.crossVectors(Pn, F);
  _vB.subVectors(st.pos['index-finger-metacarpal'], st.pos['pinky-finger-metacarpal']);
  _q.setFromAxisAngle(F, -th[0] * (_vA.dot(_vB) > 0 ? 1 : -1));
  for (let i = 0; i < THUMB_CHAIN.length; i++) rotJoint(st, THUMB_CHAIN[i], _thumbPivot, _q);
  _thumbAng3[0] = th[1];
  _thumbAng3[1] = th[2];
  _thumbAng3[2] = th[3];
  flexChain(st, THUMB_CHAIN, _thumbAng3, 0, null);
}

const scratch = new Map();
function poseHand(h, target, dt, snap = 16) {
  const a = 1 - Math.exp(-dt * snap);
  const c = h.cur;
  const th = THUMB[target.th];
  for (let i = 0; i < 4; i++) c.f[i] += (target.f[i] - c.f[i]) * a;
  for (let j = 0; j < 4; j++) c.th[j] += (th[j] - c.th[j]) * a;
  c.sp += ((target.sp ?? 0) - c.sp) * a;
  let st = scratch.get(h);
  if (!st) {
    st = { pos: {}, quat: {} };
    for (let i = 0; i < h.boneKeys.length; i++) {
      const k = h.boneKeys[i];
      st.pos[k] = v3();
      st.quat[k] = new THREE.Quaternion();
    }
    scratch.set(h, st);
  }
  applyPose(st, h.rest, h.boneKeys, c.f, c.th, c.sp, h.Pa, h.Fa);
  for (let i = 0; i < h.boneKeys.length; i++) {
    const k = h.boneKeys[i];
    h.bones[k].position.copy(st.pos[k]);
    h.bones[k].quaternion.copy(st.quat[k]);
  }
  for (let i = 0; i < h.nails.length; i++) {
    const n = h.nails[i];
    const q = st.quat[n.bone];
    n.m.position.copy(n.offL).applyQuaternion(q).add(st.pos[n.bone]);
    n.m.quaternion.copy(q).multiply(n.qL);
  }
}

// Orients a hand so its fingers point along f and its palm faces p, wrist at `at` (zero allocations)
function placeHand(h, group, at, f, p) {
  _phFw.copy(f).normalize();
  _phPw.copy(p).addScaledVector(_phFw, -p.dot(_phFw)).normalize();
  _phTw.crossVectors(_phPw, _phFw).multiplyScalar(h.hand);
  _m1.makeBasis(h.F, h.T, h.P).invert();
  _m2.makeBasis(_phFw, _phTw, _phPw).multiply(_m1);
  group.quaternion.setFromRotationMatrix(_m2);
  group.scale.setScalar(S);
  _phTmp.copy(h.wristW).multiplyScalar(S).applyQuaternion(group.quaternion);
  group.position.copy(at).sub(_phTmp);
}

// ---------------------------------------------------------------------------
// One arm: real hand + forearm + sleeve. `api` gets {h, set(at, f, p)}
// ---------------------------------------------------------------------------
function Arm({ url, sleeve, watch, api, skin = '#c68b63', mobile }) {
  const gltf = useLoader(GLTFLoader, url);
  const h = useMemo(() => buildHand(gltf, skin, mobile), [gltf, skin, mobile]);
  const handG = useRef();
  const armG = useRef();
  const geoms = useMemo(() => getSharedGeoms(mobile), [mobile]);
  const skinMat = useMemo(() => {
    const m = makeSkin(mobile, { vertexColors: false });
    m.color = new THREE.Color(skin).lerp(new THREE.Color('#f2b9a0'), 0.12);
    return m;
  }, [skin, mobile]);
  const sleeveMat = useMemo(() => getSleeveMat(sleeve), [sleeve]);

  useEffect(() => {
    api.current = {
      h,
      set(at, f, p) {
        placeHand(h, handG.current, at, f, p);
        _armFw.copy(f).normalize();
        _armPw.copy(p).addScaledVector(_armFw, -p.dot(_armFw)).normalize();
        _armSide.crossVectors(_armFw, _armPw);
        armG.current.quaternion.setFromRotationMatrix(_armM.makeBasis(_armFw, _armPw, _armSide));
        armG.current.position.copy(at);
      },
    };
    return () => { api.current = null; };
  }, [h, api]);

  return (
    <group>
      <group ref={handG}>
        <primitive object={h.root} />
      </group>
      <group ref={armG}>
        <mesh castShadow={!mobile} geometry={geoms.forearm} material={skinMat} position={[-1.55, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[1, 1, 1.12]} />
        <mesh castShadow={!mobile} geometry={geoms.wrist} material={skinMat} position={[0.02, 0, 0]} scale={[0.6, 1, 1.12]} />
        {watch && (
          <mesh geometry={geoms.watch} material={WATCH_MAT} position={[-0.32, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[1, 1, 1.12]} />
        )}
        <mesh castShadow={!mobile} geometry={geoms.sleeve} material={sleeveMat} position={[-3.6, 0, 0]} rotation={[0, 0, Math.PI / 2]} />
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Rug, floor and a brick wall behind (like the street photos)
// ---------------------------------------------------------------------------
function useRugTexture(mobile) {
  return useMemo(() => {
    const sz = mobile ? 256 : 512;
    const scale = sz / 512;
    const c = document.createElement('canvas');
    c.width = c.height = sz;
    const g = c.getContext('2d');
    g.scale(scale, scale);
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
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.5, 2.5);
    tex.anisotropy = mobile ? 1 : 4;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, [mobile]);
}

function useBrickTexture(mobile) {
  return useMemo(() => {
    const sz = mobile ? 256 : 512;
    const scale = sz / 512;
    const c = document.createElement('canvas');
    c.width = c.height = sz;
    const g = c.getContext('2d');
    g.scale(scale, scale);
    g.fillStyle = '#a7a69c'; // mortar
    g.fillRect(0, 0, 512, 512);
    const bh = 64;
    const bw = 128;
    const grimeCount = mobile ? 16 : 40;
    for (let row = 0; row < 8; row++) {
      for (let col = -1; col < 5; col++) {
        const x = col * bw + (row % 2 ? bw / 2 : 0);
        const shade = 62 + Math.floor(Math.random() * 30);
        g.fillStyle = `rgb(${shade - 14},${shade + 10},${shade - 8})`; // old greenish bricks
        g.fillRect(x + 4, row * bh + 4, bw - 8, bh - 8);
        for (let k = 0; k < grimeCount; k++) { // grime
          g.fillStyle = `rgba(20,30,20,${Math.random() * 0.25})`;
          g.fillRect(x + 4 + Math.random() * (bw - 10), row * bh + 4 + Math.random() * (bh - 10), 3, 3);
        }
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(5, 1.5);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, [mobile]);
}

function Table({ mobile }) {
  const rug = useRugTexture(mobile);
  const brick = useBrickTexture(mobile);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow={!mobile}>
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color="#b9b2a5" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0.6]} receiveShadow={!mobile}>
        <planeGeometry args={[16, 10]} />
        <meshStandardMaterial map={rug} roughness={1} />
      </mesh>
      <mesh position={[0, 3.5, -4.2]} receiveShadow={!mobile}>
        <planeGeometry args={[40, 9]} />
        <meshStandardMaterial map={brick} roughness={1} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Impact sparks when the fists bump (shared geometry + material)
// ---------------------------------------------------------------------------
const SPARKS = 16;
function Impact({ impactRef }) {
  const refs = useRef([]);
  const dirs = useMemo(
    () => Array.from({ length: SPARKS }, (_, i) => {
      const a = (i / SPARKS) * Math.PI * 2 + Math.random() * 0.3;
      return new THREE.Vector3(Math.cos(a) * 0.4, Math.sin(a), Math.random() * 1.2 - 0.3).multiplyScalar(1.2 + Math.random());
    }),
    [],
  );
  useFrame(() => {
    const A = impactRef.current;
    const age = (performance.now() - A.t) / 1000;
    const active = age >= 0 && age <= 0.45;
    for (let i = 0; i < SPARKS; i++) {
      const m = refs.current[i];
      if (!m) continue;
      if (!active) { m.visible = false; continue; }
      m.visible = true;
      m.position.set(A.x + dirs[i].x * age, A.y + dirs[i].y * age - 1.5 * age * age, dirs[i].z * age);
      m.scale.setScalar(Math.max(1 - age / 0.45, 0.01));
    }
  });
  return (
    <group>
      {dirs.map((_, i) => (
        <mesh key={i} ref={(m) => { refs.current[i] = m; }} visible={false} geometry={SPARK_GEO} material={SPARK_MAT} />
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Adaptive DPR: automatically lowers pixel ratio on struggling phones
// ---------------------------------------------------------------------------
function AdaptiveDpr({ mobile, quality }) {
  const { gl } = useThree();
  const capFor = () => {
    if (quality === 'low') return mobile ? 1 : 1.25;
    if (quality === 'high') return mobile ? 1.5 : 2;
    return mobile ? 1.35 : 1.75;
  };
  const st = useRef({
    dpr: Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, capFor()),
    slow: 0,
    fast: 0,
    lastChange: 0,
  });
  useEffect(() => {
    const target = Math.min(window.devicePixelRatio || 1, capFor());
    st.current.dpr = target;
    gl.setPixelRatio(target);
  }, [gl, mobile, quality]);
  useFrame((_, dt) => {
    const s = st.current;
    const now = performance.now();
    if (dt > 0.032) { // < ~31 fps
      s.slow += 1;
      s.fast = 0;
      if (s.slow >= 18 && now - s.lastChange > 1500 && s.dpr > 0.85) {
        s.dpr = Math.max(0.85, +(s.dpr - 0.25).toFixed(2));
        gl.setPixelRatio(s.dpr);
        s.slow = 0;
        s.lastChange = now;
      }
    } else if (dt < 0.019) { // > ~52 fps
      s.fast += 1;
      s.slow = 0;
      const cap = Math.min(window.devicePixelRatio || 1, capFor());
      if (s.fast >= 90 && now - s.lastChange > 4000 && s.dpr < cap) {
        s.dpr = Math.min(cap, +(s.dpr + 0.15).toFixed(2));
        gl.setPixelRatio(s.dpr);
        s.fast = 0;
        s.lastChange = now;
      }
    } else {
      s.slow = Math.max(0, s.slow - 1);
      s.fast = 0;
    }
  });
  return null;
}

// ---------------------------------------------------------------------------
// Low camera from the side, like filming two people playing across a rug
// ---------------------------------------------------------------------------
function CameraRig({ shift = 0, drift = false, zoom = 1 }) {
  const { camera, size } = useThree();
  const base = useRef({ x: 0, d: 1 });
  useEffect(() => {
    const aspect = size.width / size.height;
    const d = (aspect < 0.7 ? 2.0 : aspect < 1.0 ? 1.6 : aspect < 1.4 ? 1.22 : 1) * zoom;
    const x = aspect > 1.15 ? shift * d : 0;
    base.current = { x, d };
    camera.position.set(x, 2.1 * d, 6.4 * d);
    camera.lookAt(x, 1.05, 0);
    camera.updateProjectionMatrix();
  }, [camera, size, shift, zoom]);
  useFrame(({ clock }) => {
    if (!drift) return;
    const { x, d } = base.current;
    const t = clock.elapsedTime;
    camera.position.set(x + Math.sin(t * 0.18) * 0.5, (2.1 + Math.sin(t * 0.23) * 0.15) * d, 6.4 * d);
    camera.lookAt(x, 1.05, 0);
  });
  return null;
}

// ---------------------------------------------------------------------------
// The players' hands and the reveal timelines
// ---------------------------------------------------------------------------
const Y0 = 1.15; // height of the gesture hands
const PUMP_T = 0.36; // seconds per RPS pound
const X = new THREE.Vector3(1, 0, 0);
const UP = new THREE.Vector3(0, 1, 0);
const TOCAM = new THREE.Vector3(0, 0, 1);

const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = (k) => 1 - (1 - k) ** 3;
const easeIn = (k) => k ** 2.2;

function Hands({ anim, onImpact, mobile }) {
  // [me gesture, opponent gesture, me base (rps), opponent base (rps)]
  const apis = [useRef(), useRef(), useRef(), useRef()];
  const impactRef = useRef({ t: -1e9, x: 0, y: Y0 });
  const st = useRef([{ x: 3 }, { x: 3 }]);

  useFrame((_, dtRaw) => {
    const a0 = apis[0].current;
    const a1 = apis[1].current;
    const a2 = apis[2].current;
    const a3 = apis[3].current;
    if (!a0 || !a1 || !a2 || !a3) return;

    const dt = Math.min(dtRaw, 0.05);
    const now = performance.now();
    const A = anim.current;
    const rps = A.gmode === 'rps';
    const t = A.mode === 'reveal' ? (now - A.start) / 1000 : -1;
    const reach = a0.h.reach * S;
    const bumpX = reach - 0.12;

    for (let k = 0; k < 2; k++) {
      const gestApi = k === 0 ? a0 : a1;
      const baseApi = k === 0 ? a2 : a3;
      const sgn = k === 0 ? -1 : 1; // me on the left, opponent on the right
      _handF.copy(X).multiplyScalar(-sgn); // fingers point at the other player
      const g = gestureFor(A.gmode, A.picks?.[k === 0 ? (A.me ?? 0) : 1 - (A.me ?? 0)]);
      const s = st.current[k];
      let x;
      let y = Y0;
      let pose = FIST;
      let snap = 14;
      let tilt = 0;

      if (!rps) {
        const baseGroup = baseApi.h.root.parent?.parent;
        if (baseGroup) baseGroup.visible = false;
        if (t < 0) {
          const w = Math.sin(now / 180 + k * 1.4);
          s.x += (2.15 - s.x) * (1 - Math.exp(-dt * 10));
          x = s.x;
          y += Math.abs(w) * 0.06;
          tilt = w * 0.05;
        } else {
          if (t < 0.38) x = lerp(2.15, 2.8, easeOut(t / 0.38));
          else if (t < 0.6) x = lerp(2.8, bumpX, easeIn((t - 0.38) / 0.22));
          else if (t < 1.15) { x = lerp(bumpX, 1.95, easeOut((t - 0.6) / 0.55)); if (t > 0.66) { pose = g; snap = 22; } }
          else { x = 1.95; pose = g; }
          if (k === 0 && t >= 0.6 && !A.impacted) {
            A.impacted = true;
            impactRef.current.t = now;
            impactRef.current.x = 0;
            impactRef.current.y = Y0;
            onImpact?.('bump');
          }
        }
      } else {
        const baseGroup = baseApi.h.root.parent?.parent;
        if (baseGroup) baseGroup.visible = true;
        _handBaseAt.set(sgn * 2.25, Y0 - 0.5, -0.22);
        poseHand(baseApi.h, FLAT, dt, 10);
        baseApi.set(_handBaseAt, _handF, UP);
        const restY = Y0 - 0.5 + 0.42;
        x = sgn * -1.7;
        const total = PUMP_T * 3;
        if (t < 0) {
          y = restY + Math.abs(Math.sin(now / 260 + k)) * 0.05;
        } else if (t < total) {
          const ph = (t / PUMP_T) % 1;
          y = restY + 0.55 * Math.sin(Math.PI * ph) ** 0.8;
          tilt = -0.18 * Math.sin(Math.PI * ph);
          const n = Math.min(3, Math.floor(t / PUMP_T));
          if (k === 0 && (A.pumps ?? 0) < n) { A.pumps = n; onImpact?.('pump'); }
        } else {
          const kk = Math.min(1, (t - total) / 0.3);
          y = lerp(restY, restY + 0.12, easeOut(kk));
          x = lerp(1.7, 1.45, easeOut(kk));
          pose = g;
          snap = 24;
        }
        x = Math.abs(x);
      }
      s.x = x;
      poseHand(gestApi.h, pose, dt, snap);
      _handFw.copy(_handF).applyAxisAngle(TOCAM, tilt * -sgn);
      _handGestAt.set(sgn * x, y, rps ? 0.05 : 0);
      gestApi.set(_handGestAt, _handFw, TOCAM);
    }
  });

  return (
    <group>
      <Arm url="/hands/left.glb" sleeve="#2b3c63" api={apis[0]} mobile={mobile} />
      <Arm url="/hands/right.glb" sleeve="#3b3b40" api={apis[1]} skin="#b97c55" mobile={mobile} />
      <Arm url="/hands/right.glb" sleeve="#2b3c63" api={apis[2]} mobile={mobile} />
      <Arm url="/hands/left.glb" sleeve="#3b3b40" api={apis[3]} skin="#b97c55" mobile={mobile} />
      <Impact impactRef={impactRef} />
    </group>
  );
}

function Env() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pm = new THREE.PMREMGenerator(gl);
    const tex = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = tex;
    scene.environmentIntensity = 0.55;
    return () => { scene.environment = null; tex.dispose(); pm.dispose(); };
  }, [gl, scene]);
  return null;
}

export default function HandsScene({ anim, onImpact, shift = 0, drift = false, zoom = 1, paused = false, quality = 'auto' }) {
  const [mobile, setMobile] = useState(detectMobile);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    const onResize = () => setMobile(detectMobile());
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return (
    <Canvas
      shadows={!mobile && quality !== 'low'}
      dpr={quality === 'low' ? 1 : mobile ? [1, 1.5] : [1, 2]}
      frameloop={hidden || paused ? 'never' : 'always'}
      gl={{ antialias: !mobile, powerPreference: 'high-performance', stencil: false }}
      camera={{ fov: 40, near: 0.1, far: 90, position: [0, 2.1, 6.4] }}
      style={{ position: 'absolute', inset: 0 }}
      onCreated={({ gl, scene }) => {
        gl.setClearColor('#1a2233');
        scene.fog = new THREE.Fog('#1a2233', 22, 48);
      }}
    >
      <CameraRig shift={shift} drift={drift} zoom={zoom} />
      <AdaptiveDpr mobile={mobile} quality={quality} />
      {!mobile && <Env />}
      <ambientLight intensity={mobile ? 0.48 : 0.25} />
      <hemisphereLight args={['#fff4e5', '#6b5a48', mobile ? 0.85 : 0.45]} />
      <directionalLight
        position={[-3, 7, 6]}
        intensity={mobile ? 1.55 : 1.9}
        castShadow={!mobile}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
        shadow-bias={-0.0005}
      />
      {!mobile && <directionalLight position={[4, 3, -3]} intensity={0.5} color="#ffd9c0" />}
      <Table mobile={mobile} />
      <Suspense fallback={null}>
        <Hands anim={anim} onImpact={onImpact} mobile={mobile} />
      </Suspense>
    </Canvas>
  );
}
