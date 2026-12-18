// The tech a reader can say they use. stack.json lists each item with the names that
// mean it in a headline, how CISA's catalog names its products, and its GitHub repo.
// Stories, radar entries and releases get a `stack` list of item IDs, so the app only
// has to compare IDs with the reader's choice.

/**
 * Whole-word match, as the app's glossary does it: a pattern with a capital letter
 * must match exactly (Rust, React, Go 1.23), a lowercase one ignores case (kubernetes).
 */
export function namePattern(source) {
  const sensitive = /[A-Z]/.test(source.replace(/\\./g, ''));
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${source})(?=$|[^\\p{L}\\p{N}])`, sensitive ? 'u' : 'iu');
}

/** The catalog with its patterns compiled once. */
export function compileStack(items = []) {
  return items.map(item => ({
    ...item,
    names: (item.match ?? []).map(namePattern),
    products: (item.kev ?? []).map(({ vendor, product }) => ({
      vendor: new RegExp(vendor || '', 'i'),
      product: new RegExp(product || '', 'i'),
    })),
  }));
}

/** IDs of the stack items a headline is about. */
export function stackForTitle(title = '', stack = []) {
  return stack.filter(item => item.names.some(pattern => pattern.test(title))).map(item => item.id);
}

/** IDs of the stack items a CISA catalog entry affects. */
export function stackForProduct(vendor = '', product = '', stack = []) {
  return stack
    .filter(item => item.products.some(match => match.vendor.test(vendor) && match.product.test(product)))
    .map(item => item.id);
}

/** Adds `stack` to stories whose headline names something in the catalog. Returns how many. */
export function tagStories(stories, stack) {
  let tagged = 0;
  for (const story of stories) {
    const ids = stackForTitle(story.title, stack);
    if (ids.length) {
      story.stack = ids;
      tagged += 1;
    }
  }
  return tagged;
}

/** Adds `stack` to radar entries for the products they affect. */
export function tagRadar(radar, stack) {
  for (const entry of radar) {
    const ids = stackForProduct(entry.vendor, entry.product, stack);
    if (ids.length) entry.stack = ids;
  }
  return radar;
}

/** The package registry an item's code comes from, when there is exactly one. */
export function registryOf(item) {
  if (item.ecosystem) return item.ecosystem;
  const registries = new Set((item.packages ?? []).map(spec => spec.split(':')[0]));
  return registries.size === 1 ? [...registries][0] : null;
}

/**
 * What the app needs to show the catalog: no patterns, which only the pipeline uses.
 * `registry` lets the app show malicious-package counts for the registries the stack uses.
 */
export function publicCatalog(items = []) {
  return items.map(({ id, label, group, repo, ...rest }) => {
    const registry = registryOf(rest);
    return { id, label, group, ...(repo ? { repo } : {}), ...(registry ? { registry } : {}) };
  });
}
