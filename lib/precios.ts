/** Redondeo chileno a la moneda de $10: del 1 al 5 baja, del 6 al 9 sube. */
export const redondear10 = (monto: number) => Math.max(0, Math.ceil((monto - 5) / 10) * 10);

/** Precio de venta: neto + 19 % de IVA, en múltiplos de $10. */
export const conIva = (neto: number) => redondear10(Math.round(neto * 1.19));

export const sinIva = (precio: number) => Math.round(precio / 1.19);
