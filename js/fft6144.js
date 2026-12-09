// Real FFT / inverse real FFT of size 6144 = 3 x 2048 (needed by UVR MDX-Net models).
// Mixed radix: three 2048-point radix-2 complex FFTs combined with twiddle factors.
export const N = 6144;
const M = 2048, HALF = N / 2 + 1, LOG2M = 11;

// ---- radix-2 complex FFT of size 2048, in place ----
const rev = new Uint16Array(M);
for (let i = 0; i < M; i++) {
  let r = 0;
  for (let b = 0; b < LOG2M; b++) r |= ((i >> b) & 1) << (LOG2M - 1 - b);
  rev[i] = r;
}
const cosM = new Float64Array(M / 2), sinM = new Float64Array(M / 2);
for (let i = 0; i < M / 2; i++) { cosM[i] = Math.cos((2 * Math.PI * i) / M); sinM[i] = Math.sin((2 * Math.PI * i) / M); }

function fft2048(re, im, inverse) {
  for (let i = 0; i < M; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const s = inverse ? 1 : -1;
  for (let size = 2; size <= M; size <<= 1) {
    const half = size >> 1, step = M / size;
    for (let start = 0; start < M; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cosM[k * step], wi = s * sinM[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

// Twiddles e^{-2*pi*i*k/N} for k in [0, 2N) (covers r*k for r <= 2).
const cosN = new Float64Array(2 * N), sinN = new Float64Array(2 * N);
for (let i = 0; i < 2 * N; i++) { cosN[i] = Math.cos((2 * Math.PI * i) / N); sinN[i] = Math.sin((2 * Math.PI * i) / N); }

const sr = [0, 1, 2].map(() => new Float64Array(M)), si = [0, 1, 2].map(() => new Float64Array(M));

/** x: Float32Array(N) real input -> outRe/outIm: Float32Array(HALF) (bins 0..N/2), like numpy rfft. */
export function rfft(x, outRe, outIm) {
  for (let r = 0; r < 3; r++) {
    const R = sr[r], I = si[r];
    for (let m = 0; m < M; m++) { R[m] = x[3 * m + r]; I[m] = 0; }
    fft2048(R, I, false);
  }
  for (let k = 0; k < HALF; k++) {
    const km = k % M;
    let re = sr[0][km], im = si[0][km];
    for (let r = 1; r < 3; r++) {
      const t = (r * k) % N, c = cosN[t], s = -sinN[t]; // e^{-i theta}
      re += sr[r][km] * c - si[r][km] * s;
      im += sr[r][km] * s + si[r][km] * c;
    }
    outRe[k] = re; outIm[k] = im;
  }
}

/** Inverse of rfft: half spectrum (HALF bins) -> real signal Float32Array(N), like numpy irfft. */
export function irfft(inRe, inIm, out) {
  // Decimation in frequency: x[n] = (1/N) sum_r e^{+2pi i r n/N} * sum_j X[3j+r] e^{+2pi i j n/M}
  for (let r = 0; r < 3; r++) {
    const R = sr[r], I = si[r];
    for (let j = 0; j < M; j++) {
      const k = 3 * j + r;
      if (k < HALF) { R[j] = inRe[k]; I[j] = inIm[k]; } else { R[j] = inRe[N - k]; I[j] = -inIm[N - k]; } // Hermitian
    }
    fft2048(R, I, true);
  }
  for (let n = 0; n < N; n++) {
    const nm = n % M;
    let v = sr[0][nm];
    for (let r = 1; r < 3; r++) {
      const t = (r * n) % N, c = cosN[t], s = sinN[t]; // e^{+i theta}
      v += sr[r][nm] * c - si[r][nm] * s;
    }
    out[n] = v / N;
  }
}
