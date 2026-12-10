export type DocumentRole = "pliego" | "ficha_tecnica" | "formulario" | "enmienda" | "otro";

function fold(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * First pass, by file name and DGCP type. DGCP labels most files "Otro", so the
 * name carries most of the signal. Files that stay "otro" go to the model later.
 *
 * The type is only trusted from its first words. Approval acts are typed
 * "Acto de aprobación Especificaciones / Fichas Técnicas / Pliego de Condiciones ...",
 * which names the thing approved, not the file.
 */
export function guessDocumentRole(nombre: string | null, tipo: string | null): DocumentRole {
  const name = fold(nombre ?? "");
  const type = fold(tipo ?? "").trim();

  if (/sncc[_ .-]?[fd][_ .-]?\d{3}/.test(name) || /\bformulario\b/.test(name)) return "formulario";
  if (/enmienda|adenda|addenda|circular/.test(name)) return "enmienda";
  if (/pliego|condiciones especificas|terminos de referencia|\btdr\b/.test(name)) return "pliego";
  if (/ficha tecnica|especificaciones tecnicas/.test(name)) return "ficha_tecnica";
  if (/^pliego/.test(type)) return "pliego";
  if (/^(especificaciones|fichas? tecnicas?)/.test(type)) return "ficha_tecnica";
  return "otro";
}
