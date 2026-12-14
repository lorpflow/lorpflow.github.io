// World Magnetic Model WMM2025 (NOAA / British Geological Survey, public domain), valid 2025.0 - 2030.0.
// Used for one thing: the magnetic declination (angle from magnetic north to true north) so a phone compass can be turned into true north.
// Coefficients index = n(n+1)/2 + m, degree/order 12. Checked against NOAA-derived references in dev/checks/compass.mjs.
const G = [0,-29351.8,-1410.8,-2556.6,2951.1,1649.3,1361,-2404.1,1243.8,453.6,895,799.5,55.7,-281.1,12.1,-233.2,368.9,187.2,-138.7,-142,20.9,64.4,63.8,76.9,-115.7,-40.9,14.9,-60.7,79.5,-77,-8.8,59.3,15.8,2.5,-11.1,14.2,23.2,10.8,-17.5,2,-21.7,16.9,15,-16.8,0.9,4.6,7.8,3,-0.2,-2.5,-13.1,2.4,8.6,-8.7,-12.9,-1.3,-6.4,0.2,2,-1,-0.6,-0.9,1.5,0.9,-2.7,-3.9,2.9,-1.5,-2.5,2.4,-0.6,-0.1,-0.6,-0.1,1.1,-1,-0.2,2.6,-2,-0.2,0.3,1.2,-1.3,0.6,0.6,0.5,-0.1,-0.4,-0.2,-1.3,-0.7];
const H = [0,0,4545.4,0,-3133.6,-815.1,0,-56.6,237.5,-549.5,0,278.6,-133.9,212,-375.6,0,45.4,220.2,-122.9,43,106.1,0,-18.4,16.8,48.8,-59.8,10.9,72.7,0,-48.9,-14.4,-1,23.4,-7.4,-25.1,-2.3,0,7.1,-12.6,11.4,-9.7,12.7,0.7,-5.2,3.9,0,-24.8,12.2,8.3,-3.3,-5.2,7.2,-0.6,0.8,10,0,3.3,0,2.4,5.3,-9.1,0.4,-4.2,-3.8,0.9,-9.1,0,0,2.9,-0.6,0.2,0.5,-0.3,-1.2,-1.7,-2.9,-1.8,-2.3,0,-1.3,0.7,1,-1.4,0,0.6,-0.1,0.8,0.1,-1,0.1,0.2];
const DG = [0,12,9.7,-11.6,-5.2,-8,-1.3,-4.2,0.4,-15.6,-1.6,-2.4,-6,5.6,-7,0.6,1.4,0,0.6,2.2,0.9,-0.2,-0.4,0.9,1.2,-0.9,0.3,0.9,0,-0.1,-0.1,0.5,-0.1,-0.8,-0.8,0.8,-0.1,0.2,0,0.5,-0.1,0.3,0.2,0,0.2,0,-0.1,0.1,0.3,-0.3,0,0.3,-0.1,0.1,-0.1,0.1,0,0.1,0.1,0,-0.3,0,-0.1,-0.1,0,0,0,0,0,0,0,-0.1,0,0,-0.1,-0.1,-0.1,-0.1,0,0,0,0,0,0,0.1,0,0,0,-0.1,0,-0.1];
const DH = [0,0,-21.5,0,-27.7,-12.1,0,4,-0.3,-4.1,0,-1.1,4.1,1.6,-4.4,0,-0.5,2.2,0.4,1.7,1.9,0,0.3,-1.6,-0.4,0.9,0.7,0.9,0,0.6,0.5,-0.8,0,-1,0.6,-0.2,0,-0.2,0.5,-0.4,0.4,-0.5,-0.6,0.3,0.2,0,-0.3,0.3,-0.3,0.3,0.2,-0.1,-0.2,0.4,0.1,0,0,0,-0.2,0.1,-0.1,0.1,0,-0.1,0.2,0,0,0,0.1,0,0.1,0,0,0.1,0,0,0,0,0,0,0,-0.1,0.1,0,0,0,0,0,0,0,-0.1];
const EPOCH = 2025, NMAX = 12, A = 6371.2; // geomagnetic reference radius, km

/** Decimal year of a Date (UTC). */
export function decimalYear(date) {
  const y = date.getUTCFullYear(), t0 = Date.UTC(y, 0, 1), t1 = Date.UTC(y + 1, 0, 1);
  return y + (date.getTime() - t0) / (t1 - t0);
}

/** Magnetic declination in degrees, east of true north positive (add it to a magnetic heading to get a true heading).
 *  lat/lon in degrees (WGS84), height above sea level in km (0 is fine for field work). */
export function declination(latDeg, lonDeg, date = new Date(), heightKm = 0) {
  const rad = Math.PI / 180, dy = Math.min(Math.max(decimalYear(date), 2025), 2030) - EPOCH;
  // geodetic -> geocentric (WGS84)
  const a = 6378.137, f = 1 / 298.257223563, e2 = f * (2 - f), lat = latDeg * rad, lon = lonDeg * rad;
  const sl = Math.sin(lat), rc = a / Math.sqrt(1 - e2 * sl * sl);
  const p = (rc + heightKm) * Math.cos(lat), z = (rc * (1 - e2) + heightKm) * sl;
  const r = Math.hypot(p, z), phi = Math.asin(z / r), sp = Math.sin(phi), cp = Math.cos(phi);
  // Schmidt semi-normalised Legendre functions and their derivatives with respect to phi
  const P = [], dP = [];
  for (let n = 0; n <= NMAX; n++) { P.push(new Array(n + 1).fill(0)); dP.push(new Array(n + 1).fill(0)); }
  P[0][0] = 1;
  for (let n = 1; n <= NMAX; n++) {
    for (let m = 0; m <= n; m++) {
      if (n === m) {
        const c = n === 1 ? 1 : Math.sqrt(1 - 1 / (2 * n));
        P[n][n] = c * cp * P[n - 1][n - 1];
        dP[n][n] = c * (cp * dP[n - 1][n - 1] - sp * P[n - 1][n - 1]);
      } else if (m === n - 1) {
        const c = Math.sqrt(2 * n - 1);
        P[n][m] = c * sp * P[n - 1][m];
        dP[n][m] = c * (cp * P[n - 1][m] + sp * dP[n - 1][m]);
      } else {
        const k = Math.sqrt((n + m) * (n - m)), q = Math.sqrt((n - 1 + m) * (n - 1 - m));
        P[n][m] = ((2 * n - 1) * sp * P[n - 1][m] - q * P[n - 2][m]) / k;
        dP[n][m] = ((2 * n - 1) * (cp * P[n - 1][m] + sp * dP[n - 1][m]) - q * dP[n - 2][m]) / k;
      }
    }
  }
  // field components in the geocentric frame
  let X = 0, Y = 0;
  for (let n = 1; n <= NMAX; n++) {
    const rr = Math.pow(A / r, n + 2);
    for (let m = 0; m <= n; m++) {
      const i = n * (n + 1) / 2 + m, g = G[i] + dy * DG[i], h = H[i] + dy * DH[i];
      X -= rr * (g * Math.cos(m * lon) + h * Math.sin(m * lon)) * dP[n][m];
      Y += rr * m * (g * Math.sin(m * lon) - h * Math.cos(m * lon)) * P[n][m];
    }
  }
  Y /= cp;
  // geocentric -> geodetic north/east (Z does not change the declination)
  let Z = 0;
  for (let n = 1; n <= NMAX; n++) {
    const rr = Math.pow(A / r, n + 2);
    for (let m = 0; m <= n; m++) {
      const i = n * (n + 1) / 2 + m, g = G[i] + dy * DG[i], h = H[i] + dy * DH[i];
      Z -= (n + 1) * rr * (g * Math.cos(m * lon) + h * Math.sin(m * lon)) * P[n][m];
    }
  }
  const dphi = phi - lat, Xg = X * Math.cos(dphi) - Z * Math.sin(dphi);
  return Math.atan2(Y, Xg) / rad;
}
