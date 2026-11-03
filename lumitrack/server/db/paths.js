// Ubicación de los datos persistentes (SQLite).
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
