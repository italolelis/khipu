/* ---------------------------------------------------------------------------
   THE GUARD EVERY FIGURE ENDPOINT'S TEST CALLS ON ITS RESPONSE. ADR-0009.

   "A figure is a union, never a null" is a rule about everything a response
   carries, so it is checked by walking the whole body rather than the fields a
   test remembered to name. Reported with the path, so a failure says which figure.

   WHAT IS REFUSED: `null` (a missing figure that says nothing), `undefined` (an
   own property that JSON would drop, which reads as "absent" and is the same
   silence), `NaN` and `±Infinity` (JSON turns them into `null`), and a WITHHELD
   figure with no reason, which is `null` wearing a field. The last is checked
   wherever an object has `status: "WITHHELD"`.

   A FABRICATED IDENTIFIER IS THE SAME SILENCE IN ANOTHER FIELD: `id: 0` and
   `security_id: ""` were what a handler wrote when the source had no id, and they
   address nothing (or, for an empty key, everything that lacks one). A key named
   `id` or ending `_id` holding `0` or `""` is refused; an absent id is the field
   being omitted, or a 500, never a stand-in.
--------------------------------------------------------------------------- */
export function holesIn(value: unknown, path = "$"): string[] {
  if (value === null) return [`${path} is null`];
  if (value === undefined) return [`${path} is undefined`];
  if (typeof value === "number") return Number.isFinite(value) ? [] : [`${path} is ${value}`];
  if (Array.isArray(value)) return value.flatMap((v, i) => holesIn(v, `${path}[${i}]`));
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    const own = Object.entries(o).flatMap(([k, v]) => {
      const invented = (k === "id" || k.endsWith("_id")) && (v === 0 || v === "")
        ? [`${path}.${k} is ${JSON.stringify(v)}, an identifier that was invented`] : [];
      return [...invented, ...holesIn(v, `${path}.${k}`)];
    });
    if (o.status === "WITHHELD" && !(typeof o.reason === "string" && o.reason.trim())) {
      own.push(`${path} is WITHHELD with no reason`);
    }
    return own;
  }
  return [];
}

export function assertNoHoles(value: unknown, label = "body") {
  const holes = holesIn(value, label);
  if (holes.length) throw new Error(`A figure is missing without saying so:\n  - ${holes.join("\n  - ")}`);
}
