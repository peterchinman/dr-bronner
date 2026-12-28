/* Layout recipes derived from src/site.ts.

   Each recipe is a name, its minimum viewport width and height, and its
   mutually exclusive CSS `@media` condition, generated automatically from the
   ordered recipe list in src/site.ts. */
import { recipeMedia } from "./layout-spec.ts";
import { site } from "./site.ts";
import type { SiteRecipeName } from "./site.ts";

export type RecipeName = SiteRecipeName;

export interface RecipeMeta {
  readonly media: string;
  readonly minWidth: number;
  readonly minHeight: number;
}

export const recipeNames: readonly RecipeName[] = site.recipes.map(recipe => recipe.name);

export const recipes: Record<RecipeName, RecipeMeta> = Object.fromEntries(
  site.recipes.map((recipe, index) => [
    recipe.name,
    { media: recipeMedia(site.recipes, index), minWidth: recipe.minWidth, minHeight: recipe.minHeight ?? 0 },
  ]),
) as Record<RecipeName, RecipeMeta>;

/** Return the active recipe name for a given viewport (width, height) in pixels. */
export function recipeForViewport(width: number, height: number): RecipeName {
  let activeWidth = 0;
  for (const recipe of site.recipes) {
    if (width >= recipe.minWidth && recipe.minWidth >= activeWidth) activeWidth = recipe.minWidth;
  }
  let active: RecipeName = site.recipes[0]!.name;
  for (const recipe of site.recipes) {
    if (recipe.minWidth === activeWidth && height >= (recipe.minHeight ?? 0)) active = recipe.name;
  }
  return active;
}

/** Return the base (standard-height) recipe name for a given viewport width in pixels. */
export function recipeForWidth(width: number): RecipeName {
  return recipeForViewport(width, 0);
}
