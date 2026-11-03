/** Recolecta datos de hardware en Electron para recomendar un perfil. */
import os from "node:os";
import { app } from "electron";

const GPU_PROBE_TIMEOUT_MS = 1500;
const SOFTWARE_VENDOR_ID = 5140; // Microsoft Basic Render Driver

/**
 * @returns {Promise<{ totalMemBytes: number, threads: number, gpuAccelerated: boolean|undefined }>}
 */
export async function probeHardware() {
  const totalMemBytes = os.totalmem();
  const threads = os.availableParallelism();
  let gpuAccelerated;

  try {
    console.time('getGPUInfo("complete")');
    const gpuInfo = await Promise.race([
      app.getGPUInfo("complete"),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("getGPUInfo timeout")), GPU_PROBE_TIMEOUT_MS);
      }),
    ]);
    console.timeEnd('getGPUInfo("complete")');

    const featureStatus = app.getGPUFeatureStatus();
    gpuAccelerated = deriveGpuAccelerated(gpuInfo, featureStatus);
  } catch (err) {
    try {
      console.timeEnd('getGPUInfo("complete")');
    } catch {
      // timeEnd sin time previo (fallo antes de time).
    }
    console.warn("[perf] Probe GPU incompleto:", err?.message || err);
    gpuAccelerated = undefined;
  }

  return { totalMemBytes, threads, gpuAccelerated };
}

/**
 * false solo con señales claras de software rendering.
 * No usa auxAttributes.softwareRendering.
 * @returns {boolean|undefined}
 */
function deriveGpuAccelerated(gpuInfo, featureStatus) {
  if (!gpuInfo || !featureStatus) return undefined;

  const compositing = featureStatus.gpu_compositing;
  if (compositing != null) {
    if (typeof compositing !== "string" || !compositing.startsWith("enabled")) {
      return false;
    }
  }

  const devices = Array.isArray(gpuInfo.gpuDevice) ? gpuInfo.gpuDevice : [];
  const active = devices.find((d) => d && d.active === true);
  if (active) {
    if (active.vendorId === SOFTWARE_VENDOR_ID) return false;
    const label = String(active.deviceString || "");
    if (label.includes("Basic Render") || label.includes("SwiftShader")) {
      return false;
    }
  }

  return true;
}
