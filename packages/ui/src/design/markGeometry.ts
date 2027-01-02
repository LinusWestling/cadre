// Same proportions as scripts/alloy.svg. Sample its links and
// put the dots on sphere surfaces so rotation has depth at every angle.
const dot = 22.75 / 192;
const half = 38 / 192;
const height = 70 / 192;
const lift = 3 / 192;
const radius = 5.5 / 192;
const vertices = [
  [0, -height / 2 - lift],
  [-half, height / 2 - lift],
  [half, height / 2 - lift],
] as const;

function alongEdge(x: number, y: number, edge: number) {
  const [a, b] = [vertices[edge] ?? vertices[0], vertices[(edge + 1) % 3] ?? vertices[1]];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return (x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2 < radius ** 2;
}

function makePoints() {
  let seed = 41;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  function point(x: number, y: number, z: number, node = -1, localX = 0, localY = 0) {
    const angle = random() * Math.PI * 2;
    const distance = 0.16 + random() * 1.15;
    return {
      x,
      y,
      z,
      node,
      localX,
      localY,
      fromX: Math.cos(angle) * distance,
      fromY: Math.sin(angle) * distance * 0.63,
      fromZ: -0.5 - random() * 2.4,
      delay: random() * 0.48,
      size: 0.56 + random() * 0.66,
      alpha: 0.72 + random() * 0.28,
    };
  }
  const points: ReturnType<typeof point>[] = [];
  for (let row = 0; row < 100; row++) {
    for (let col = 0; col < 105; col++) {
      const x = (col - 52) * 0.0061 + (random() - 0.5) * 0.0038;
      const y = (row - 51) * 0.0061 + (random() - 0.5) * 0.0038;
      const inside = vertices.some(([vx, vy]) => (x - vx) ** 2 + (y - vy) ** 2 < (dot * 0.9) ** 2);
      if (!inside && vertices.some((_, edge) => alongEdge(x, y, edge))) {
        points.push(point(x, y, (random() - 0.5) * 0.045));
      }
    }
  }
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const count = 1240;
  vertices.forEach(([x, y], node) => {
    for (let index = 0; index < count; index++) {
      const latitude = 1 - (2 * (index + 0.5)) / count;
      const ring = Math.sqrt(1 - latitude * latitude) * dot;
      const angle = index * goldenAngle + (random() - 0.5) * 0.07;
      points.push(point(x, y, ring * Math.sin(angle), node, ring * Math.cos(angle), latitude * dot));
    }
  });
  return points;
}

export const points = makePoints();
export const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Shared camera and surface lighting for the two particle sequences. The caller reuses the output. */
export function markCamera(yaw: number, pitch: number, spin: number) {
  const [cy, sy, cx, sx] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const spins = vertices.map((_, index) => {
    const angle = spin * (index === 1 ? -0.00055 : 0.00048) + index * 0.65;
    return [Math.cos(angle), Math.sin(angle)] as const;
  });
  const result = { x: 0, y: 0, perspective: 1, illumination: 1, weight: 1 };
  return (point: (typeof points)[number], progress: number, zoom: number) => {
    const remain = 1 - progress;
    const rotation = spins[point.node];
    let localX = 0;
    let localZ = point.z;
    result.illumination = 0.63;
    result.weight = 0.95;
    if (rotation) {
      const [cosine, sine] = rotation;
      localX = point.localX * cosine + point.z * sine;
      localZ = point.z * cosine - point.localX * sine;
      // Light the sphere from the camera, with enough fill to retain the far side and rim.
      const front = clamp((point.localY * sx + (localZ * cy - localX * sy) * cx) / dot);
      result.illumination = 0.13 + front ** 0.7 * 0.86;
      result.weight = 0.65 + front * 1.17;
    }
    const expansion = progress + zoom * 3.8;
    const x = (point.x + localX) * expansion + point.fromX * (remain + zoom * 0.85);
    const y = (point.y + point.localY) * expansion + point.fromY * (remain + zoom * 0.85);
    const z = localZ * progress + point.fromZ * remain + zoom * (1.05 - localZ);
    const rx = x * cy + z * sy;
    const rz = z * cy - x * sy;
    const depth = y * sx + rz * cx;
    result.perspective = 1 / Math.max(0.25, 1 - depth * 0.65);
    result.x = rx * result.perspective;
    result.y = (y * cx - rz * sx) * result.perspective;
    return result;
  };
}
