/**
 * Motor genérico de relleno de PDF AcroForm, manejado por fieldMap.<año>.json
 * — nunca por nombres de campo hardcodeados en el código. Si un campo del
 * mapa no existe en el PDF cargado, NO se genera nada a medias: se revierte
 * todo y se lanza un error con la lista exacta de qué faltó (spec sección 7,
 * "Reglas del llenado").
 */

export class FieldMapMismatchError extends Error {
  constructor(missing) {
    super(
      `El PDF cargado no coincide con el mapa de campos (¿es el año correcto?). ` +
        `Campos que no se encontraron:\n` +
        missing.map((m) => `  - ${m}`).join("\n")
    );
    this.name = "FieldMapMismatchError";
    this.missing = missing;
  }
}

/**
 * @param {string|{field:string,type?:string,dollarsField?:string,centsField?:string}} mapEntry
 * @param {*} value
 * @param {import('pdf-lib').PDFForm} form
 * @param {string} key - nombre semántico (para mensajes de error)
 * @param {string[]} missing - acumulador de errores
 */
function applyField(mapEntry, value, form, key, missing) {
  if (value === undefined || value === null || value === "") return;

  if (typeof mapEntry === "object" && mapEntry.dollarsField) {
    const dollars = Math.trunc(Number(value) || 0);
    const cents = Math.round((Math.abs(Number(value) || 0) - Math.abs(dollars)) * 100);
    try {
      form.getTextField(mapEntry.dollarsField).setText(String(dollars));
    } catch (e) {
      missing.push(`${key}.dollars -> "${mapEntry.dollarsField}" (${e.message})`);
    }
    if (mapEntry.centsField) {
      try {
        form.getTextField(mapEntry.centsField).setText(String(cents).padStart(2, "0"));
      } catch (e) {
        missing.push(`${key}.cents -> "${mapEntry.centsField}" (${e.message})`);
      }
    }
    return;
  }

  const fieldName = typeof mapEntry === "string" ? mapEntry : mapEntry.field;
  const fieldType = typeof mapEntry === "string" ? "text" : mapEntry.type || "text";
  if (!fieldName) return;

  try {
    if (fieldType === "checkbox") {
      const cb = form.getCheckBox(fieldName);
      if (value) cb.check();
      else cb.uncheck();
    } else if (fieldType === "dropdown") {
      form.getDropdown(fieldName).select(String(value));
    } else {
      form.getTextField(fieldName).setText(String(value));
    }
  } catch (e) {
    missing.push(`${key} -> "${fieldName}" (${e.message})`);
  }
}

/**
 * Rellena un PDF AcroForm usando una sección del fieldMap ("f1065" o "k1")
 * y un objeto de valores con las mismas claves semánticas.
 * @param {ArrayBuffer|Uint8Array} pdfBytes
 * @param {Record<string, any>} fieldMapSection
 * @param {Record<string, any>} values
 * @param {{flatten?: boolean}} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function fillPdf(pdfBytes, fieldMapSection, values, options = {}) {
  if (!window.PDFLib) {
    throw new Error("pdf-lib no está cargado (revisa el script de admin.html).");
  }
  const { PDFDocument } = window.PDFLib;
  const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const form = pdfDoc.getForm();

  const missing = [];
  for (const [key, mapEntry] of Object.entries(fieldMapSection)) {
    if (!mapEntry) continue; // entrada sin mapear todavía (fieldMap incompleto) — se omite, no es error
    applyField(mapEntry, values[key], form, key, missing);
  }

  if (missing.length) {
    throw new FieldMapMismatchError(missing);
  }

  form.updateFieldAppearances();
  if (options.flatten) form.flatten();
  return pdfDoc.save();
}

export function downloadPdf(bytes, filename) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
