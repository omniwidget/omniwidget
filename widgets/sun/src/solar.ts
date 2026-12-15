/**
 * Sun event times from latitude/longitude, using the standard low-precision
 * astronomical formulas (accurate to about a minute, which is what a widget
 * shows).
 */
const rad = Math.PI / 180
const DAY_MS = 86_400_000
const J1970 = 2_440_588
const J2000 = 2_451_545
const OBLIQUITY = rad * 23.4397
const J0 = 0.0009

const toDays = (ms: number) => ms / DAY_MS - 0.5 + J1970 - J2000
const fromJulian = (j: number) => (j + 0.5 - J1970) * DAY_MS

const meanAnomaly = (d: number) => rad * (357.5291 + 0.98560028 * d)
const eclipticLongitude = (m: number) =>
  m + rad * (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m)) + rad * 102.9372 + Math.PI
const declination = (l: number) => Math.asin(Math.sin(OBLIQUITY) * Math.sin(l))
const transit = (ds: number, m: number, l: number) => J2000 + ds + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * l)

export interface SunDay {
  /** Epoch ms; undefined during polar day/night. */
  readonly dawn?: number
  readonly sunrise?: number
  readonly noon: number
  readonly sunset?: number
  readonly dusk?: number
}

/** Sun times for the solar day containing `atMs`. */
export const sunDay = (atMs: number, latitude: number, longitude: number): SunDay => {
  const lw = rad * -longitude
  const phi = rad * latitude
  const d = toDays(atMs)
  const n = Math.round(d - J0 - lw / (2 * Math.PI))
  const ds = J0 + lw / (2 * Math.PI) + n
  const m = meanAnomaly(ds)
  const l = eclipticLongitude(m)
  const dec = declination(l)
  const jNoon = transit(ds, m, l)

  const pair = (altitudeDeg: number) => {
    const cosW = (Math.sin(altitudeDeg * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec))
    if (cosW < -1 || cosW > 1) return undefined
    const w = Math.acos(cosW)
    const jSet = transit(J0 + (w + lw) / (2 * Math.PI) + n, m, l)
    return { rise: fromJulian(jNoon - (jSet - jNoon)), set: fromJulian(jSet) }
  }
  const sun = pair(-0.833)
  const civil = pair(-6)
  return {
    noon: fromJulian(jNoon),
    ...(civil ? { dawn: civil.rise, dusk: civil.set } : {}),
    ...(sun ? { sunrise: sun.rise, sunset: sun.set } : {})
  }
}
