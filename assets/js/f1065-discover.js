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
  // No usar field.constructor.name: el bundle de pdf-lib viene minificado y
  // los nombres de clase quedan como letras sueltas ("r", "n"...). En vez de
  // eso comparamos contra las clases reales que expone window.PDFLib.
  const L = window.PDFLib || {};
  const checks = [
    ["TextField", L.PDFTextField],
    ["CheckBox", L.PDFCheckBox],
    ["Dropdown", L.PDFDropdown],
    ["RadioGroup", L.PDFRadioGroup],
    ["OptionList", L.PDFOptionList],
    ["Button", L.PDFButton],
    ["Signature", L.PDFSignature],
  ];
  for (const [label, klass] of checks) {
    if (klass && field instanceof klass) return label;
  }
  return field.constructor?.name || "Desconocido";
}

function getTooltip(field, pdfDoc) {
  try {
    const PDFName = window.PDFLib.PDFName;
    // Muchos PDF del IRS vienen de Adobe LiveCycle/XFA — el TU a veces solo
    // está puesto en un campo padre (Parent), no en el widget hoja. Subimos
    // la cadena de padres hasta encontrarlo o quedarnos sin más.
    let dict = field.acroField?.dict;
    for (let i = 0; i < 10 && dict; i++) {
      const tu = dict.get(PDFName.of("TU"));
      if (tu) return tu.decodeText?.() ?? String(tu);
      const parentRef = dict.get(PDFName.of("Parent"));
      dict = parentRef ? pdfDoc.context.lookup(parentRef) : null;
    }
    return "";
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
        // annots.get(j) es la PDFRef sin resolver — hay que des-referenciarla
        // con el context antes de comparar, si no, nunca va a calzar con
        // widget.dict (esto hacía que "page" saliera siempre "?").
        const resolved = pdfDoc.context.lookup(annots.get(j));
        if (resolved === widget.dict) {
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
      tooltip: getTooltip(field, pdfDoc),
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
