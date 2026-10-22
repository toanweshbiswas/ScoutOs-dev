import { cache } from "react";

// The time zone dates are shown in. Browsers and the Mac app use their own (undefined: the machine's zone). The
// server runs in UTC, so its pages set the user's zone per request (components/shell.tsx), or an evening import
// in India would read as the day before. React's cache() keeps the value per request on the server.
const holder = cache(() => ({ tz: undefined as string | undefined }));
export const displayZone = (): string | undefined => holder().tz;
export const setDisplayZone = (tz: string) => {
  holder().tz = tz;
};
