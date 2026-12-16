export const zone = "Europe/Madrid";
export const day = (date = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(date);
export const later = (days) => day(new Date(Date.now() + days * 86400000));
