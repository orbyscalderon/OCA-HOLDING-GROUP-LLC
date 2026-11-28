/**
 * Modo desarrollador: enumera los campos AcroForm de un PDF (f1065.pdf o
 * f1065sk1.pdf tal como los publica el IRS) para armar fieldMap.<año>.json
 * a mano. No asume ningún nombre de campo de antemano — simplemente lista
 * lo que encuentre en el PDF que el usuario suba.
 *
 * Requiere que pdf-lib esté cargado como global `PDFLib` (script UMD por
 * CDN en admin.html) — este módulo nunca hace fetch ni sube nada a ningún
 * servidor, todo ocurre en el navegador con los bytes que el propio
 * usuario adjuntó.
 */

function fieldTypeName(field) {
  // pdf-lib expone el tipo vía el nombre de la clase (PDFTextField,
  // PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFOptionList, PDFButton...).
  return field.constructor?.name?.replace(/^PDF/, "") || "Desconocido";
}

function getTooltip(field) {
  try {
    const PDFName = window.PDFLib.PDFName;
    const tu = field.acroField?.dict?.get(PDFName.of("TU"));
    return tu ? tu.decodeText?.() ?? String(tu) : "";
  } catch (e) {
    return "";
  }
}

function getPositionInfo(field, pdfDoc) {
  try {
    const widgets = field.acroField.getWidgets();
    if (!widgets.length) return null;
    const widget = widgets[0];
    const rect = widget.getRectangle();
    // Encuentra el índice de página buscando qué página referencia este widget.
    const pages = pdfDoc.getPages();
    let pageIndex = null;
    for (let i = 0; i < pages.length; i++) {
      const annots = pages[i].node.Annots?.();
      if (!annots) continue;
      for (let j = 0; j < annots.size(); j++) {
        if (annots.get(j) === widget.dict) {
          pageIndex = i;
          break;
        }
      }
      if (pageIndex !== null) break;
    }
    return { page: pageIndex != null ? pageIndex + 1 : "?", rect };
  } catch (e) {
    return null;
  }
}

/**
 * @param {ArrayBuffer|Uint8Array} pdfBytes
 * @returns {Promise<{fields: Array<{name: string, type: string, page: number|string, rect: object|null, tooltip: string}>, pageCount: number}>}
 */
export async function discoverFields(pdfBytes) {
  if (!window.PDFLib) {
    throw new Error("pdf-lib no está cargado (revisa el script de admin.html).");
  }
  const { PDFDocument } = window.PDFLib;
  const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const form = pdfDoc.getForm();
  const fields = form.getFields();

  const rows = fields.map((field) => {
    const position = getPositionInfo(field, pdfDoc);
    return {
      name: field.getName(),
      type: fieldTypeName(field),
      page: position?.page ?? "?",
      rect: position?.rect ?? null,
      tooltip: getTooltip(field),
    };
  });

  return { fields: rows, pageCount: pdfDoc.getPageCount() };
}

/**
 * Modo desarrollador: escribe el nombre corto de cada campo de texto DENTRO
 * de sí mismo, para poder identificarlo visualmente al abrir el PDF en un
 * lector — como pide el spec ("Botón 'Rellenar con el nombre del campo'").
 * Devuelve los bytes del PDF modificado (no toca el original).
 * @param {ArrayBuffer|Uint8Array} pdfBytes
 */
export async function fillFieldsWithOwnNames(pdfBytes) {
  const { PDFDocument } = window.PDFLib;
  const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const form = pdfDoc.getForm();
  for (const field of form.getFields()) {
    if (fieldTypeName(field) !== "TextField") continue;
    try {
      field.setText(field.getName());
    } catch (e) {
      // Algunos campos de texto tienen longitud máxima u otras restricciones
      // — se ignoran, esto es solo una ayuda visual de depuración.
    }
  }
  form.updateFieldAppearances();
  return pdfDoc.save();
}

/** Exporta la lista de campos descubiertos a un archivo .json descargable. */
export function downloadDiscoveredFieldsAsJson(discoverResult, filename) {
  const blob = new Blob([JSON.stringify(discoverResult, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
