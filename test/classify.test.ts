import { describe, expect, it } from "vitest";
import { guessDocumentRole } from "../src/documents/classify";

// Names and types below are from live /procesos/documentos responses read on 2026-12-10.
const ACTO_INICIO = "Acto de aprobación Especificaciones / Fichas Técnicas / Pliego de Condiciones e Inicio del Procedimiento";
const ACTO_BASES =
  "Acto de Aprobación de las bases de la contratación (Especificaciones / Fichas Técnicas / Pliego de Condiciones) ";

describe("guessDocumentRole", () => {
  it.each([
    ["Pliego CP-0041 .pdf", "Pliego de Condiciones", "pliego"],
    ["PLIEGO  DE ARRENDAMIENTO DE LOCAL COMERCIAL.pdf", "Especificaciones/Ficha Técnica", "pliego"],
    ["TERMINOS DE REFERENCIA.pdf", "Otro", "pliego"],
    ["Bases del proceso.pdf", "Pliego de Condiciones", "pliego"],
    ["4_FICHA_TECNICA_RENOVACION_LICENCIAMIENTO_VXRAIL.pdf", "Especificaciones/Ficha Técnica", "ficha_tecnica"],
    ["ESPECIFICACION TECNICA 0008..pdf", "Especificaciones/Ficha Técnica", "ficha_tecnica"],
    ["SNCC_F034_Presentacion_de_Oferta (10).docx", "Oferta técnica", "formulario"],
    ["Copia de FORMULARIO 33 OFERTA ECONOMICA.docx", "Otro", "formulario"],
    ["SNCCP-PROV-F-040- Formulario debida diligencia y conflicto de interes.docx", "Otro", "formulario"],
    ["MAE.pdf", "Acta simple Máxima Autoridad Ejecutiva autorizando el Proceso", "otro"],
    ["CERTIFICACION DE APROPIACION.PDF", "Certificado de Apropiación Presupuestaria", "otro"],
  ])("%s (%s) is %s", (nombre, tipo, role) => {
    expect(guessDocumentRole(nombre, tipo)).toBe(role);
  });

  it("does not take an approval act for the document it approves", () => {
    expect(guessDocumentRole("AUTORIZACION MAE.PDF", ACTO_INICIO)).toBe("otro");
    expect(guessDocumentRole("DICTAMEN.PDF", ACTO_BASES)).toBe("otro");
    expect(guessDocumentRole("Acto de inicio.pdf", ACTO_BASES)).toBe("otro");
    expect(guessDocumentRole("ACTO DE APROBACION 0008..pdf", ACTO_INICIO)).toBe("otro");
  });

  it("handles missing name and type", () => {
    expect(guessDocumentRole(null, null)).toBe("otro");
  });
});
