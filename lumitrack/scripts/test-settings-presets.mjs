/**
 * Verifica presets vs SETTINGS_SCHEMA y que applyProfile deje la DB consistente.
 * Uso: node scripts/test-settings-presets.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dataDir = mkdtempSync(path.join(tmpdir(), "lumitrack-settings-"));
process.env.LUMITRACK_DATA_DIR = dataDir;

const { closeDb } = await import("../server/db/connection.js");
const { PRESETS, PRESET_KEYS, isPresetName } = await import(
  "../server/services/performancePresets.js"
);
const {
  SETTINGS_SCHEMA,
  applyProfile,
  getSettings,
  hasStored,
  updateSetting,
} = await import("../server/services/settingsService.js");

try {
  // Cada preset define exactamente las PRESET_KEYS.
  for (const [name, preset] of Object.entries(PRESETS)) {
    assert.ok(isPresetName(name), `preset conocido: ${name}`);
    const keys = Object.keys(preset);
    assert.deepEqual(
      [...keys].sort(),
      [...PRESET_KEYS].sort(),
      `preset "${name}" debe definir todas las PRESET_KEYS`,
    );

    for (const key of PRESET_KEYS) {
      assert.ok(
        Object.hasOwn(SETTINGS_SCHEMA, key),
        `"${key}" debe estar en SETTINGS_SCHEMA`,
      );
      const def = SETTINGS_SCHEMA[key];
      const value = preset[key];
      assert.equal(
        typeof value,
        def.type,
        `${name}.${key}: tipo ${def.type}`,
      );
      if (def.oneOf) {
        assert.ok(
          def.oneOf.includes(value),
          `${name}.${key}=${value} debe estar en oneOf`,
        );
      }
      if (def.type === "number") {
        if (def.min !== undefined) {
          assert.ok(value >= def.min, `${name}.${key} >= min`);
        }
        if (def.max !== undefined) {
          assert.ok(value <= def.max, `${name}.${key} <= max`);
        }
      }
    }
  }

  // Defaults de schema = preset alto (para claves de preset).
  for (const key of PRESET_KEYS) {
    assert.equal(
      SETTINGS_SCHEMA[key].default,
      PRESETS.alto[key],
      `default de ${key} debe ser el de alto`,
    );
  }

  // applyProfile escribe todo y deja la DB consistente.
  for (const name of Object.keys(PRESETS)) {
    const settings = applyProfile(name, "user");
    assert.equal(settings.perfProfile, name);
    assert.equal(settings.perfProfileSource, "user");
    for (const key of PRESET_KEYS) {
      assert.equal(settings[key], PRESETS[name][key], `${name}.${key}`);
      assert.equal(hasStored(key), true, `hasStored(${key})`);
    }
    assert.equal(hasStored("perfProfile"), true);
    assert.equal(hasStored("perfProfileSource"), true);

    const again = getSettings();
    assert.equal(again.perfProfile, name);
    for (const key of PRESET_KEYS) {
      assert.equal(again[key], PRESETS[name][key]);
    }
  }

  // Cambiar un ajuste suelto marca personalizado.
  applyProfile("alto", "user");
  updateSetting("fpsCap", 20);
  const custom = getSettings();
  assert.equal(custom.fpsCap, 20);
  assert.equal(custom.perfProfile, "personalizado");
  assert.equal(custom.perfProfileSource, "user");
  assert.equal(custom.barCount, PRESETS.alto.barCount);

  // Elegir un perfil sobreescribe los ajustes sueltos.
  applyProfile("medio", "user");
  const afterProfile = getSettings();
  assert.equal(afterProfile.fpsCap, PRESETS.medio.fpsCap);
  assert.equal(afterProfile.barCount, 80);
  assert.equal(PRESETS.bajo.barCount, 60);

  // "Sin límite" (0) es válido; barras solo 60/80/100.
  updateSetting("fpsCap", 0);
  assert.equal(getSettings().fpsCap, 0);
  updateSetting("barCount", 60);
  assert.equal(getSettings().barCount, 60);

  // Validación: valor fuera de la lista / perfil inválido.
  assert.throws(() => updateSetting("fpsCap", 999), (err) => err.status === 400);
  assert.throws(() => updateSetting("fpsCap", 25), (err) => err.status === 400);
  assert.throws(() => updateSetting("barCount", 70), (err) => err.status === 400);
  assert.throws(() => applyProfile("ultra", "user"), (err) => err.status === 400);

  console.log("OK: test-settings-presets");
} finally {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true });
}
