// Ubicación de los datos persistentes (SQLite) y cache borrable.
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");

// En la app empaquetada el proceso principal setea esta variable a
// <userData>/data antes de importar el servidor. Sin Electron (node start.js)
// se usa lumitrack/data.
export const DATA_DIR = process.env.LUMITRACK_DATA_DIR
  ? path.resolve(process.env.LUMITRACK_DATA_DIR)
  : path.join(ROOT, "data");

export const DB_FILE = path.join(DATA_DIR, "lumitrack.db");

/** Cache en disco borrable (no afecta historial/preferencias en SQLite). */
export const CACHE_DIR = path.join(DATA_DIR, "cache");

/** Audio temporal / artefactos del pipeline de features (Fase C). */
export const ANALYSIS_CACHE_DIR = path.join(CACHE_DIR, "analysis");
