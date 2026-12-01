import {
  BufferGeometry,
  LatheGeometry,
  Vector2,
  Color,
  Float32BufferAttribute,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
} from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Local origin is the handle inside the curled glove. +Z runs back to the
// elbow. The shell, cuff, knuckle plates and finger pads share one draw.
export function createGripGlove() {
  const pieces: BufferGeometry[] = [];
  const shade = new Color();
  function part(geometry: BufferGeometry, hex: number, x: number, y: number, z: number) {
    geometry.translate(x, y, z);
    const count = geometry.getAttribute("position").count;
    const rgb = new Float32Array(count * 3);
    shade.setHex(hex);
    for (let i = 0; i < count; i++) shade.toArray(rgb, i * 3);
    geometry.setAttribute("color", new Float32BufferAttribute(rgb, 3));
    pieces.push(geometry);
  }
  function pad(hex: number, x: number, y: number, z: number, sx: number, sy: number, sz: number) {
    part(new SphereGeometry(1, 12, 8).scale(sx, sy, sz), hex, x, y, z);
  }
  const fabric = 0xd9e8ec;
  const rubber = 0x243859;
  // Tailor the pressure sleeve along the forearm. The raised seams and folds
  // catch the scene light as the wrist rolls, even with a low sun.
  const profile: Vector2[] = [];
  const rings = 48;
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const roll = Math.sin(Math.PI * t) * (0.003 * Math.cos(t * 44) + 0.0018 * Math.cos(t * 69));
    profile.push(new Vector2(0.053 + 0.018 * t + roll, 0.122 + t * 0.45));
  }
  const shell = new LatheGeometry(profile, 32).rotateX(Math.PI / 2);
  const vertices = shell.getAttribute("position");
  const cloth = new Float32Array(vertices.count * 3);
  for (let i = 0; i < vertices.count; i++) {
    const x = vertices.getX(i);
    const y = vertices.getY(i);
    const z = vertices.getZ(i);
    const angle = Math.atan2(y, x);
    const seam = Math.cos(2 * (angle - 0.4));
    const stripe = z > 0.27 && z < 0.305;
    const color = stripe ? 0xf88b62 : seam > 0.89 ? 0x307f91 : seam < -0.65 ? 0xa3c7cf : fabric;
    shade.setHex(color).multiplyScalar(0.94 + 0.06 * Math.cos((z - 0.122) * 98));
    shade.toArray(cloth, 3 * i);
  }
  shell.setAttribute("color", new Float32BufferAttribute(cloth, 3));
  shell.translate(0, -0.016, 0);
  pieces.push(shell);
  // Fabric bellows at the wrist and a contrasting gauntlet band.
  for (const z of [0.171, 0.193, 0.215]) {
    pad(0x676c69, 0, -0.016, z, 0.066, 0.065, 0.009);
  }
  pad(rubber, 0, -0.012, 0.114, 0.067, 0.061, 0.032);
  pad(0xfb8161, 0, -0.013, 0.139, 0.069, 0.063, 0.019);
  pad(fabric, 0.009, -0.012, 0.052, 0.052, 0.043, 0.071);
  for (let i = 0; i < 4; i++) {
    const z = -0.024 + i * 0.02;
    pad(rubber, -0.015, -0.014, z, 0.036, 0.024, 0.013);
    pad(0x949d98, -0.018, 0.003, z, 0.034, 0.018, 0.012);
    pad(fabric, -0.008, 0.014, z, 0.019, 0.008, 0.009);
  }
  // Reinforced thumb saddle and three articulated knuckle scales. Each plate
  // sits on a darker welt so the joints read under both skylight and direct sun.
  pad(rubber, 0.031, 0.018, 0.002, 0.025, 0.026, 0.045);
  pad(0xb3bcb7, 0.034, 0.022, 0.002, 0.023, 0.024, 0.038);
  for (const z of [0.026, 0.049, 0.072]) {
    pad(0x296775, 0.011, 0.023, z, 0.041, 0.012, 0.014);
    pad(0xcddfe8, 0.011, 0.027, z, 0.036, 0.01, 0.011);
  }
  const geometry = mergeGeometries(pieces)!;
  for (const piece of pieces) piece.dispose();
  const glove = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  glove.name = "mc:fp-glove";
  return glove;
}
