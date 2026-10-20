import { geoMercator, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import land110 from "world-atlas/land-110m.json";

// Places for the People map, matched from LinkedIn's free-text locations ("South Delhi, Delhi, India",
// "San Francisco Bay Area", "India"). A small built-in table, no geocoding service: the most specific
// match wins (city, then state or region, then country). Anything unmatched is counted as "Unplaced".

type LatLon = [number, number];

const CITIES: Record<string, LatLon> = {
  // India
  "new delhi": [28.61, 77.21], delhi: [28.65, 77.23], "south delhi": [28.53, 77.22], gurugram: [28.46, 77.03], gurgaon: [28.46, 77.03],
  noida: [28.54, 77.39], ghaziabad: [28.67, 77.45], faridabad: [28.41, 77.32], mumbai: [19.08, 72.88], "navi mumbai": [19.03, 73.03],
  thane: [19.22, 72.98], pune: [18.52, 73.86], bengaluru: [12.97, 77.59], bangalore: [12.97, 77.59], hyderabad: [17.39, 78.49],
  secunderabad: [17.44, 78.5], chennai: [13.08, 80.27], kolkata: [22.57, 88.36], ahmedabad: [23.02, 72.57], gandhinagar: [23.22, 72.65],
  surat: [21.17, 72.83], vadodara: [22.31, 73.18], jaipur: [26.91, 75.79], udaipur: [24.59, 73.71], jodhpur: [26.24, 73.02],
  lucknow: [26.85, 80.95], kanpur: [26.45, 80.33], chandigarh: [30.73, 76.78], mohali: [30.7, 76.72], indore: [22.72, 75.86],
  bhopal: [23.26, 77.41], nagpur: [21.15, 79.09], kochi: [9.93, 76.27], cochin: [9.93, 76.27], thiruvananthapuram: [8.52, 76.94],
  coimbatore: [11.02, 76.96], mysuru: [12.3, 76.64], mysore: [12.3, 76.64], visakhapatnam: [17.69, 83.22], bhubaneswar: [20.3, 85.82],
  patna: [25.59, 85.14], ranchi: [23.34, 85.31], guwahati: [26.14, 91.74], dehradun: [30.32, 78.03], goa: [15.3, 74.12],
  panaji: [15.49, 73.83], amritsar: [31.63, 74.87], ludhiana: [30.9, 75.86], varanasi: [25.32, 82.97], agra: [27.18, 78.01],
  kharagpur: [22.35, 87.23], roorkee: [29.85, 77.89], manipal: [13.35, 74.79], vellore: [12.92, 79.13], pilani: [28.36, 75.6],
  // Rest of the world
  "san francisco": [37.77, -122.42], "san francisco bay area": [37.6, -122.2], "bay area": [37.6, -122.2], "palo alto": [37.44, -122.14],
  "mountain view": [37.39, -122.08], "san jose": [37.34, -121.89], "menlo park": [37.45, -122.18], "los angeles": [34.05, -118.24],
  seattle: [47.61, -122.33], "new york": [40.71, -74.01], "new york city": [40.71, -74.01], brooklyn: [40.68, -73.94], boston: [42.36, -71.06],
  cambridge: [42.37, -71.11], chicago: [41.88, -87.63], austin: [30.27, -97.74], dallas: [32.78, -96.8], houston: [29.76, -95.37],
  atlanta: [33.75, -84.39], miami: [25.76, -80.19], washington: [38.91, -77.04], "washington dc": [38.91, -77.04], denver: [39.74, -104.99],
  toronto: [43.65, -79.38], vancouver: [49.28, -123.12], montreal: [45.5, -73.57], london: [51.51, -0.13], manchester: [53.48, -2.24],
  edinburgh: [55.95, -3.19], dublin: [53.35, -6.26], paris: [48.86, 2.35], berlin: [52.52, 13.4], munich: [48.14, 11.58],
  frankfurt: [50.11, 8.68], hamburg: [53.55, 9.99], amsterdam: [52.37, 4.9], rotterdam: [51.92, 4.48], brussels: [50.85, 4.35],
  zurich: [47.38, 8.54], geneva: [46.2, 6.14], stockholm: [59.33, 18.07], copenhagen: [55.68, 12.57], oslo: [59.91, 10.75],
  helsinki: [60.17, 24.94], madrid: [40.42, -3.7], barcelona: [41.39, 2.17], lisbon: [38.72, -9.14], milan: [45.46, 9.19],
  rome: [41.9, 12.5], vienna: [48.21, 16.37], prague: [50.08, 14.44], warsaw: [52.23, 21.01], tallinn: [59.44, 24.75],
  istanbul: [41.01, 28.98], "tel aviv": [32.09, 34.78], dubai: [25.2, 55.27], "abu dhabi": [24.45, 54.38], doha: [25.29, 51.53],
  riyadh: [24.71, 46.68], cairo: [30.04, 31.24], lagos: [6.52, 3.38], nairobi: [-1.29, 36.82], "cape town": [-33.92, 18.42],
  johannesburg: [-26.2, 28.05], singapore: [1.35, 103.82], "kuala lumpur": [3.14, 101.69], jakarta: [-6.21, 106.85],
  bangkok: [13.76, 100.5], "ho chi minh city": [10.82, 106.63], manila: [14.6, 120.98], "hong kong": [22.32, 114.17],
  shanghai: [31.23, 121.47], beijing: [39.9, 116.41], shenzhen: [22.54, 114.06], taipei: [25.03, 121.57], seoul: [37.57, 126.98],
  tokyo: [35.68, 139.69], sydney: [-33.87, 151.21], melbourne: [-37.81, 144.96], brisbane: [-27.47, 153.03], perth: [-31.95, 115.86],
  auckland: [-36.85, 174.76], "são paulo": [-23.55, -46.63], "sao paulo": [-23.55, -46.63], "mexico city": [19.43, -99.13],
  "buenos aires": [-34.6, -58.38], bogotá: [4.71, -74.07], bogota: [4.71, -74.07], santiago: [-33.45, -70.67], lima: [-12.05, -77.04],
  karachi: [24.86, 67.0], lahore: [31.52, 74.36], dhaka: [23.81, 90.41], colombo: [6.93, 79.86], kathmandu: [27.72, 85.32],
};

// States and regions LinkedIn uses as the middle part (or alone: "Karnataka, India", "Greater Delhi Area").
const REGIONS: Record<string, LatLon> = {
  karnataka: [15.0, 75.7], maharashtra: [19.6, 75.5], "tamil nadu": [11.1, 78.6], telangana: [17.9, 79.0], "andhra pradesh": [15.9, 79.7],
  kerala: [10.4, 76.3], gujarat: [22.6, 71.6], rajasthan: [26.6, 73.8], "uttar pradesh": [26.9, 80.9], "madhya pradesh": [23.5, 77.9],
  "west bengal": [23.0, 87.9], haryana: [29.1, 76.1], punjab: [31.0, 75.4], bihar: [25.6, 85.6], odisha: [20.5, 84.4], assam: [26.2, 92.9],
  uttarakhand: [30.1, 79.2], "greater delhi area": [28.61, 77.21], "delhi ncr": [28.61, 77.21], ncr: [28.61, 77.21],
  "mumbai metropolitan region": [19.08, 72.88], "greater bengaluru area": [12.97, 77.59], "greater hyderabad area": [17.39, 78.49],
  "greater chennai area": [13.08, 80.27], "pune/pimpri-chinchwad area": [18.52, 73.86], "greater kolkata area": [22.57, 88.36],
  california: [36.8, -119.4], "new york metropolitan area": [40.71, -74.01], texas: [31.0, -99.0], massachusetts: [42.3, -71.8],
  washington: [47.4, -120.5], illinois: [40.0, -89.2], florida: [28.6, -82.4], ontario: [50.0, -85.0], "british columbia": [53.7, -127.6],
  "greater london": [51.51, -0.13], "london area": [51.51, -0.13], england: [52.4, -1.5], scotland: [56.5, -4.2],
};

const COUNTRIES: Record<string, LatLon> = {
  india: [22.0, 79.0], "united states": [39.5, -98.4], usa: [39.5, -98.4], "united states of america": [39.5, -98.4],
  "united kingdom": [54.0, -2.5], uk: [54.0, -2.5], canada: [56.0, -106.0], australia: [-25.3, 133.8], "new zealand": [-41.0, 174.0],
  singapore: [1.35, 103.82], "united arab emirates": [24.0, 54.0], uae: [24.0, 54.0], "saudi arabia": [23.9, 45.1], qatar: [25.3, 51.2],
  germany: [51.2, 10.4], france: [46.6, 2.2], netherlands: [52.1, 5.3], belgium: [50.6, 4.6], switzerland: [46.8, 8.2],
  ireland: [53.4, -8.2], spain: [40.4, -3.7], portugal: [39.6, -8.0], italy: [42.8, 12.5], austria: [47.6, 14.1],
  sweden: [62.0, 15.0], norway: [61.0, 9.0], denmark: [56.0, 10.0], finland: [64.0, 26.0], poland: [52.1, 19.4], estonia: [58.6, 25.0],
  "czech republic": [49.8, 15.5], czechia: [49.8, 15.5], israel: [31.0, 34.8], turkey: [39.0, 35.2], türkiye: [39.0, 35.2],
  egypt: [26.8, 30.8], nigeria: [9.1, 8.7], kenya: [0.0, 37.9], "south africa": [-30.6, 22.9], ghana: [7.9, -1.0],
  japan: [36.2, 138.3], "south korea": [36.5, 127.9], korea: [36.5, 127.9], china: [35.9, 104.2], "hong kong sar": [22.32, 114.17],
  taiwan: [23.7, 121.0], indonesia: [-2.5, 118.0], malaysia: [4.2, 102.0], thailand: [15.9, 100.9], vietnam: [14.1, 108.3],
  philippines: [12.9, 121.8], bangladesh: [23.7, 90.4], pakistan: [30.4, 69.3], "sri lanka": [7.9, 80.8], nepal: [28.4, 84.1],
  brazil: [-14.2, -51.9], mexico: [23.6, -102.6], argentina: [-38.4, -63.6], chile: [-35.7, -71.5], colombia: [4.6, -74.3], peru: [-9.2, -75.0],
  mauritius: [-20.3, 57.6], oman: [21.5, 55.9], bahrain: [26.0, 50.6], kuwait: [29.3, 47.5], luxembourg: [49.8, 6.1], cyprus: [35.1, 33.4],
  greece: [39.1, 21.8], romania: [45.9, 25.0], hungary: [47.2, 19.5], ukraine: [48.4, 31.2], russia: [61.5, 105.3],
};

export interface Place {
  key: string;
  label: string;
  lat: number;
  lon: number;
}

const clean = (s: string) => s.toLowerCase().replace(/[.]/g, "").replace(/\s+/g, " ").trim();
const titled = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export function placeOf(location: string | null): Place | null {
  if (!location) return null;
  const parts = location.split(",").map(clean).filter(Boolean);
  for (const part of parts) {
    const p = part.replace(/^greater /, "").replace(/ (area|region|metropolitan area|metropolitan region)$/, "");
    const c = CITIES[part] ?? CITIES[p];
    if (c) return { key: `c:${CITIES[part] ? part : p}`, label: titled(CITIES[part] ? part : p), lat: c[0], lon: c[1] };
  }
  for (const part of parts) {
    const r = REGIONS[part];
    if (r) return { key: `r:${part}`, label: titled(part.replace(/^greater /, "")), lat: r[0], lon: r[1] };
  }
  for (const part of [...parts].reverse()) {
    const c = COUNTRIES[part];
    if (c) return { key: `k:${part}`, label: titled(part), lat: c[0], lon: c[1] };
  }
  return null;
}

// The world outline, drawn once per server start: Mercator (like Apple Maps in Mesh) from 84°N to 62°S,
// 960 wide. Antarctica is left off; nobody's profile is there and it would take a third of the height.
export const MAP_W = 960;
const projection = geoMercator().fitWidth(MAP_W, { type: "MultiPoint", coordinates: [[-180, 84], [180, -62]] });
export const MAP_H = Math.round(projection([180, -62])![1]);
projection.clipExtent([[0, 0], [MAP_W, MAP_H]]);
let landPath: string | null = null;

export function worldLand(): string {
  if (landPath === null) {
    const topo = land110 as unknown as Parameters<typeof feature>[0] & { objects: { land: Parameters<typeof feature>[1] } };
    landPath = geoPath(projection)(feature(topo, topo.objects.land) as never) ?? "";
  }
  return landPath;
}

export function project(lat: number, lon: number): [number, number] {
  const p = projection([lon, lat]);
  return p ? [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10] : [0, 0];
}
