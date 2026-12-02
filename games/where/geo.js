// 어디게?: Mapillary에서 거리 사진 고르기, 거리·점수 계산
import { MAPILLARY_TOKEN } from "../../assets/mapillary-config.js";

export const hasToken = () => /^MLY\|/.test(MAPILLARY_TOKEN || "");
export const token = () => MAPILLARY_TOKEN;

// 거리 사진이 많은 세계 여러 곳 (위도, 경도). 여기서 무작위로 고른 뒤 주변 사진을 찾음
const SEEDS = [
  // 한국
  [37.5665, 126.978], [35.1796, 129.0756], [35.8714, 128.6014], [35.1595, 126.8526], [33.4996, 126.5312],
  [37.7519, 128.8761], [35.8242, 127.148], [36.3504, 127.3845], [37.4563, 126.7052],
  // 아시아
  [35.6812, 139.7671], [34.6937, 135.5023], [43.0618, 141.3545], [33.5902, 130.4017], [35.0116, 135.7681],
  [25.033, 121.5654], [22.3193, 114.1694], [1.3521, 103.8198], [13.7563, 100.5018], [3.139, 101.6869],
  [-6.2088, 106.8456], [14.5995, 120.9842], [21.0278, 105.8342], [10.8231, 106.6297], [28.6139, 77.209],
  [19.076, 72.8777], [12.9716, 77.5946], [27.7172, 85.324], [6.9271, 79.8612], [25.2048, 55.2708],
  [41.0082, 28.9784], [32.0853, 34.7818], [43.222, 76.8512], [47.8864, 106.9057], [-8.65, 115.2167],
  // 유럽
  [51.5074, -0.1278], [53.4808, -2.2426], [55.9533, -3.1883], [53.3498, -6.2603], [48.8566, 2.3522],
  [45.764, 4.8357], [43.2965, 5.3698], [40.4168, -3.7038], [41.3851, 2.1734], [37.3891, -5.9845],
  [38.7223, -9.1393], [41.1579, -8.6291], [41.9028, 12.4964], [45.4642, 9.19], [40.8518, 14.2681],
  [52.52, 13.405], [48.1351, 11.582], [53.5511, 9.9937], [52.3676, 4.9041], [50.8503, 4.3517],
  [47.3769, 8.5417], [48.2082, 16.3738], [50.0755, 14.4378], [52.2297, 21.0122], [50.0647, 19.945],
  [47.4979, 19.0402], [55.6761, 12.5683], [59.3293, 18.0686], [59.9139, 10.7522], [60.1699, 24.9384],
  [59.437, 24.7536], [56.9496, 24.1052], [54.6872, 25.2797], [37.9838, 23.7275], [44.4268, 26.1025],
  [42.6977, 23.3219], [44.7866, 20.4489], [45.815, 15.9819], [46.0569, 14.5058], [64.1466, -21.9426],
  [50.4501, 30.5234], [55.7558, 37.6173], [59.9311, 30.3609], [46.2044, 6.1432], [43.7696, 11.2558],
  // 아메리카
  [40.7128, -74.006], [42.3601, -71.0589], [38.9072, -77.0369], [41.8781, -87.6298], [25.7617, -80.1918],
  [33.749, -84.388], [29.7604, -95.3698], [39.7392, -104.9903], [47.6062, -122.3321], [37.7749, -122.4194],
  [34.0522, -118.2437], [36.1699, -115.1398], [33.4484, -112.074], [43.6532, -79.3832], [45.5017, -73.5673],
  [49.2827, -123.1207], [51.0447, -114.0719], [19.4326, -99.1332], [20.6597, -103.3496], [4.711, -74.0721],
  [6.2442, -75.5812], [-12.0464, -77.0428], [-0.1807, -78.4678], [-33.4489, -70.6693], [-34.6037, -58.3816],
  [-23.5505, -46.6333], [-22.9068, -43.1729], [-34.9011, -56.1645], [23.1136, -82.3666], [9.9281, -84.0907],
  // 아프리카
  [30.0444, 31.2357], [31.6295, -7.9811], [33.5731, -7.5898], [36.8065, 10.1815], [6.5244, 3.3792],
  [5.6037, -0.187], [-1.2921, 36.8219], [0.3476, 32.5825], [9.03, 38.74], [-33.9249, 18.4241],
  [-26.2041, 28.0473], [14.7167, -17.4677],
  // 오세아니아
  [-33.8688, 151.2093], [-37.8136, 144.9631], [-27.4698, 153.0251], [-31.9505, 115.8605], [-36.8485, 174.7633],
  [-41.2865, 174.7762], [-43.5321, 172.6362],
];

const rand = (a, b) => a + Math.random() * (b - a);

async function imagesNear(lat, lng) {
  const d = 0.03; // 약 3km 사방 (Mapillary bbox 크기 제한 안쪽)
  const bbox = [lng - d, lat - d, lng + d, lat + d].map((n) => n.toFixed(5)).join(",");
  const url = `https://graph.mapillary.com/images?access_token=${encodeURIComponent(MAPILLARY_TOKEN)}&fields=id,geometry,is_pano&bbox=${bbox}&limit=60`;
  let res;
  try { res = await fetch(url); } catch { throw new Error("Mapillary에 연결할 수 없어요"); }
  if (res.status === 401 || res.status === 403) throw new Error("Mapillary 토큰이 올바르지 않아요");
  if (res.status === 429) throw new Error("Mapillary 요청이 너무 많아요. 잠시 후 다시 해 주세요");
  if (!res.ok) return [];
  const d2 = await res.json();
  return (d2.data || []).filter((x) => x.geometry?.coordinates);
}

// 장소 하나: 무작위 시드 근처에서 사진을 찾고, 360° 사진이 있으면 우선
async function pickOne(used) {
  for (let tries = 0; tries < 8; tries++) {
    const [la, ln] = SEEDS[Math.floor(Math.random() * SEEDS.length)];
    const lat = la + rand(-0.12, 0.12), lng = ln + rand(-0.12, 0.12);
    const imgs = (await imagesNear(lat, lng)).filter((x) => !used.has(x.id));
    if (!imgs.length) continue;
    const panos = imgs.filter((x) => x.is_pano);
    const pool = panos.length && Math.random() < 0.8 ? panos : imgs;
    const img = pool[Math.floor(Math.random() * pool.length)];
    const [ilng, ilat] = img.geometry.coordinates;
    return { image_id: String(img.id), lat: ilat, lng: ilng };
  }
  throw new Error("거리 사진을 찾지 못했어요. 다시 시도해 주세요");
}

// 장소 n개 (서로 다른 시드에서 고르도록 노력)
export async function pickLocations(n, onProgress) {
  const out = [];
  const used = new Set();
  while (out.length < n) {
    const loc = await pickOne(used);
    if (out.some((o) => distance(o.lat, o.lng, loc.lat, loc.lng) < 50000)) continue; // 너무 가까운 장소는 다시
    used.add(loc.image_id);
    out.push(loc);
    onProgress?.(out.length, n);
  }
  return out;
}

// 거리(m), 점수 (서버 geo.sql 의 geo_distance / geo_points 와 같은 식)
export function distance(lat1, lng1, lat2, lng2) {
  const r = (x) => (x * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}
export const pointsFor = (m) => (m == null ? 0 : m <= 25 ? 5000 : Math.round(5000 * Math.exp(-m / 2000000)));
export const fmtDist = (m) => (m == null ? "-" : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toLocaleString("ko-KR", { maximumFractionDigits: m < 100000 ? 1 : 0 })} km`);
