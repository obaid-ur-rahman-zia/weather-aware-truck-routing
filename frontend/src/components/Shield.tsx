import { cn } from "@/lib/utils";

/** Route letter in an interstate-style shield (the map's DOM markers use the same `.shield` class). */
export function Shield({ letter, onSign = false }: { letter: string; onSign?: boolean }) {
  return <span className={cn("shield", onSign && "shield--sign")}>{letter}</span>;
}
