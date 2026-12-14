// What identify said of each person, laid on their turns as traits when they are sent.
// ponytail: held in this process for at least the 10,000 people identified last, in two generations:
// a person identified joins the young one, and when it fills the old one is dropped whole. Dropping
// the oldest key one at a time made every call scan the holes a Map's deletions leave. A person
// identified only in another instance carries nothing here.
const MOST_PEOPLE = 10_000;
let young = new Map();
let old = new Map();

const held = (user) => {
  if (user == null || user === "") return undefined;
  const key = String(user);
  return young.get(key) ?? old.get(key);
};

// Each call's traits over the ones before.
export function keep(user, traits) {
  young.set(String(user), { ...held(user), ...traits });
  if (young.size >= MOST_PEOPLE) [old, young] = [young, new Map()];
}

export const traitsOf = (user, properties) => beside(held(user), properties);

// Traits as the app gave them, less any the turn's properties also name: those go out as properties,
// masked. Undefined when none are left.
export function beside(traits, properties) {
  if (traits == null || typeof traits !== "object" || Array.isArray(traits)) return undefined;
  const named = (k) => properties != null && typeof properties === "object" && Object.hasOwn(properties, k) && properties[k] !== undefined;
  const left = Object.fromEntries(Object.entries(traits).filter(([k]) => !named(k)));
  return Object.keys(left).length ? left : undefined;
}
