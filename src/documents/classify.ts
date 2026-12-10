export type DocumentRole = "pliego" | "ficha_tecnica" | "formulario" | "enmienda" | "otro";

function fold(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * First pass, by file name and DGCP type. DGCP labels most files "Otro", so the
 * name carries most of the signal. Files that stay "otro" go to the model later.
 */
export function guessDocumentRole(nombre: string | null, tipo: string | null): DocumentRole {
  const name = fold(nombre ?? "");
  const type = fold(tipo ?? "");

  if (/sncc[_ .-]?[fd][_ .-]?\d{3}/.test(name)) return "formulario";
  if (/enmienda|adenda|addenda|circular/.test(name)) return "enmienda";
  if (/pliego|condiciones especificas|terminos de referencia|\btdr\b/.test(name)) return "pliego";
  if (/ficha tecnica|especificaciones tecnicas/.test(name) || /especificaciones|ficha tecnica/.test(type)) {
    return "ficha_tecnica";
  }
  return "otro";
}
