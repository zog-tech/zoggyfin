/**
 * A small FFT for the beat analysis: the magnitudes of a real frame whose
 * length is a power of two. The real frame is packed into a complex frame of
 * half the length, so one transform costs about half of a plain complex FFT.
 * The tables are made once per size. No dependency: the analysis needs only
 * this.
 *
 * Pure, so it is unit-tested.
 */

export interface RealFft {
  readonly size: number;
  /** Writes |X[k]| for k = 0 … size/2 into `out` (length size/2 + 1). `input` is not changed. */
  magnitudes(input: Float32Array, out: Float32Array): void;
}

export function createRealFft(size: number): RealFft {
  if (size < 4 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
  const half = size / 2;
  const bits = Math.round(Math.log2(half));
  const rev = new Uint32Array(half);
  for (let i = 0; i < half; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  // Twiddles for the half-size complex transform, and for the real split.
  const cosH = new Float64Array(half / 2 || 1);
  const sinH = new Float64Array(half / 2 || 1);
  for (let i = 0; i < half / 2; i++) {
    cosH[i] = Math.cos((-2 * Math.PI * i) / half);
    sinH[i] = Math.sin((-2 * Math.PI * i) / half);
  }
  const cosN = new Float64Array(half);
  const sinN = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    cosN[k] = Math.cos((-2 * Math.PI * k) / size);
    sinN[k] = Math.sin((-2 * Math.PI * k) / size);
  }
  const re = new Float64Array(half);
  const im = new Float64Array(half);

  return {
    size,
    magnitudes(input, out) {
      for (let i = 0; i < half; i++) {
        const j = rev[i] as number;
        re[j] = input[2 * i] as number;
        im[j] = input[2 * i + 1] as number;
      }
      for (let len = 2; len <= half; len <<= 1) {
        const step = half / len;
        const h = len >> 1;
        for (let start = 0; start < half; start += len) {
          for (let k = 0; k < h; k++) {
            const wr = cosH[k * step] as number;
            const wi = sinH[k * step] as number;
            const a = start + k;
            const b = a + h;
            const br = re[b] as number;
            const bi = im[b] as number;
            const tr = wr * br - wi * bi;
            const ti = wr * bi + wi * br;
            const ar = re[a] as number;
            const ai = im[a] as number;
            re[b] = ar - tr;
            im[b] = ai - ti;
            re[a] = ar + tr;
            im[a] = ai + ti;
          }
        }
      }
      // Split the packed transform Z into the real input's transform X.
      const z0r = re[0] as number;
      const z0i = im[0] as number;
      out[0] = Math.abs(z0r + z0i);
      out[half] = Math.abs(z0r - z0i);
      for (let k = 1; k < half; k++) {
        const zr = re[k] as number;
        const zi = im[k] as number;
        const cr = re[half - k] as number;
        const ci = -(im[half - k] as number);
        // Even part E = (Z[k] + conj Z[N/2-k]) / 2, odd part O = (Z[k] - conj Z[N/2-k]) / 2i.
        const er = (zr + cr) / 2;
        const ei = (zi + ci) / 2;
        const or = (zi - ci) / 2;
        const oi = -(zr - cr) / 2;
        const wr = cosN[k] as number;
        const wi = sinN[k] as number;
        const xr = er + wr * or - wi * oi;
        const xi = ei + wr * oi + wi * or;
        out[k] = Math.sqrt(xr * xr + xi * xi);
      }
    },
  };
}
