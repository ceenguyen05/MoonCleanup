import { Color, Float32BufferAttribute, InstancedMesh, MeshStandardMaterial, Object3D, Vector3 } from "three/webgpu";
import { rockGeometry, rockRestY } from "../lookdev/props";
import { mulberry32 } from "../sky/star-catalog";

// Ejecta on the outskirts of Boreal. Leave the southeast approach, gate
// ring, and service desks clear. Offsets are metres in the counter's frame.
const BEDS = [
  [28, 3],
  [8, 32],
  [-22, 19],
  [37, 21],
  [24, 48],
  [-36, -17],
  [5, -43],
] as const;

/** Keep fracture planes at the base and soften weathered upper edges. Bake mineral variation once for the whole bed. */
function ejectaGeometry() {
  const geometry = rockGeometry(43);
  const positions = geometry.getAttribute("position");
  const normals = geometry.getAttribute("normal");
  const adjacent = new Map<string, Vector3>();
  const shared: Vector3[] = [];
  const face = new Vector3();
  const colors = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const y = positions.getY(i);
    const z = positions.getZ(i);
    const key = [x, y, z].map((v) => Math.round(v * 10000)).join(",");
    let sum = adjacent.get(key);
    if (!sum) {
      sum = new Vector3();
      adjacent.set(key, sum);
    }
    sum.add(face.fromBufferAttribute(normals, i));
    shared.push(sum);
    const vein = Math.sin(x * 6 + y * 3 + Math.sin(z * 4));
    const tint = 0.93 + 0.13 * vein;
    colors.set([tint * (1 + 0.025 * vein), tint, tint * (1 - 0.04 * vein)], i * 3);
  }
  for (const sum of adjacent.values()) sum.normalize();
  for (let i = 0; i < normals.count; i++) {
    face.fromBufferAttribute(normals, i);
    if (face.y > -0.15) face.lerp(shared[i]!, 0.5).normalize();
    normals.setXYZ(i, face.x, face.y, face.z);
  }
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}

export function createBorealRocks(radius: number) {
  const random = mulberry32(73109);
  const perBed = 14;
  const rocks = new InstancedMesh(
    ejectaGeometry(),
    new MeshStandardMaterial({ roughness: 0.94, vertexColors: true }),
    BEDS.length * perBed,
  );
  const stone = new Object3D();
  const color = new Color();
  let index = 0;
  for (const [east, south] of BEDS) {
    for (let i = 0; i < perBed; i++) {
      const angle = random() * Math.PI * 2;
      const spread = Math.sqrt(random()) * 6;
      const x = east + spread * Math.cos(angle);
      const z = south + spread * Math.sin(angle) * 0.55;
      const size = i === 0 ? 0.85 : 0.09 + random() ** 2 * 0.48;
      stone.scale.set(size * (1.1 + random()), size * (0.48 + random() * 0.4), size);
      stone.rotation.y = angle;
      stone.position.set(x, Math.sqrt(radius * radius - x * x - z * z) - radius + rockRestY(stone.scale.y), z);
      stone.updateMatrix();
      rocks.setMatrixAt(index, stone.matrix);
      // Same bare-rock tone band as the worksite scatter (scatter-rules rockTone): lighter than the dark dust, so the
      // ejecta's sunlit flanks and silhouettes read (map/visual pass 2026-11-20; was 0.065-0.14).
      // Look pass 2026-11-20b: warm grey keyed to the regolith (was a pale cool grey).
      const tone = 0.1 + random() * 0.09;
      rocks.setColorAt(index++, color.setRGB(tone * 1.07, tone * 0.98, tone * 0.84));
    }
  }
  rocks.name = "mc:boreal-ejecta";
  rocks.receiveShadow = true;
  rocks.castShadow = true;
  rocks.matrixAutoUpdate = false;
  return rocks;
}
