import { BoxGeometry, CanvasTexture, Mesh, MeshBasicMaterial, SRGBColorSpace } from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/** Enamel nameboard carried by the habitat's two roof ribs. One atlas and one draw. */
export function createBorealNameboard() {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 256;
  const ink = canvas.getContext("2d");
  if (!ink) return null;
  ink.fillStyle = "#193d47";
  ink.fillRect(0, 0, 1024, 256);
  ink.fillStyle = "#d99a46";
  ink.fillRect(12, 12, 198, 232);
  ink.fillStyle = "#192e35";
  ink.font = "bold 150px Arial, sans-serif";
  ink.fillText("01", 25, 183);
  ink.fillStyle = "#edf0de";
  ink.font = "bold 150px Arial, sans-serif";
  ink.fillText("BOREAL", 241, 167);
  ink.font = "bold 33px Arial, sans-serif";
  ink.fillText("LUNAR SURFACE OPERATIONS", 249, 218);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;

  const plate = new BoxGeometry(5.4, 1.35, 0.1);
  const rails = [-1.8, 1.8].map((x) => new BoxGeometry(0.09, 1.05, 0.1).translate(x, -1.15, 0));
  // The large faces get the lettering; edges and posts sample the painted margin.
  for (const piece of [plate, ...rails]) {
    const uv = piece.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      if (piece !== plate || i < 16) uv.setXY(i, 0.004, 0.5);
    }
  }
  const geometry = mergeGeometries([plate, ...rails])!;
  for (const piece of [plate, ...rails]) piece.dispose();
  // Internally lit signage remains legible against a low sun and during the night shift.
  const board = new Mesh(geometry, new MeshBasicMaterial({ map }));
  board.name = "mc:boreal-nameboard";
  board.position.set(0, 4.85, 0);
  return board;
}
