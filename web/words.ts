import { DAY_NAMES, isoWeekday, MONTHS } from "../src/shop/time.ts";

/** "Mon 11 January" */
export const dayText = (date: string) => `${DAY_NAMES[isoWeekday(date) - 1]!.slice(0, 3)} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
/** "Mon 11 January, 15:30" */
export const whenText = (stamp: string) => `${dayText(stamp.slice(0, 10))}, ${stamp.slice(11, 16)}`;
export const lengthText = (minutes: number) => (minutes % 60 ? `${minutes} min` : minutes === 60 ? "1 hour" : `${minutes / 60} hours`);
/** "gemma-4-26b-a4b-it" out of "@cf/google/gemma-4-26b-a4b-it" */
export const modelText = (id: string) => id.split("/").at(-1)!;
export const todayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
