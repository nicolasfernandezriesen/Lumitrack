/**
 * Casos de recommendProfile (sin Electron).
 * Uso: node scripts/test-hardware-profile.mjs
 */
import assert from "node:assert/strict";
import { recommendProfile } from "../server/services/hardwareProfile.js";

const GIB = 1024 ** 3;

const cases = [
  {
    name: "PC de desarrollo",
    input: { totalMemBytes: 31.4 * GIB, threads: 16, gpuAccelerated: true },
    expected: "alto",
  },
  {
    name: "notebook 8 GB",
    input: { totalMemBytes: 7.4 * GIB, threads: 4, gpuAccelerated: true },
    expected: "medio",
  },
  {
    name: "equipo de 4 GB",
    input: { totalMemBytes: 3.4 * GIB, threads: 2, gpuAccelerated: true },
    expected: "bajo",
  },
  {
    name: "16 GB en VM sin aceleración",
    input: { totalMemBytes: 15.4 * GIB, threads: 8, gpuAccelerated: false },
    expected: "bajo",
  },
  {
    name: "detección fallida",
    input: { totalMemBytes: undefined, threads: undefined, gpuAccelerated: undefined },
    expected: "alto",
  },
];

for (const { name, input, expected } of cases) {
  const got = recommendProfile(input);
  assert.equal(got, expected, `${name}: esperado ${expected}, obtuvo ${got}`);
  console.log(`OK  ${name} → ${got}`);
}

console.log("OK: test-hardware-profile");
