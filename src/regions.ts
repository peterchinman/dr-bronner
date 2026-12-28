/* Region, stack, and column views derived from the single source of truth in
   src/site.ts. scripts/compile.ts, tests, and any tooling import from here or
   directly from src/site.ts without duplicating definitions. */
import type { ColumnSpec, FlowSpec, IntrinsicStackSpec, RegionSpec } from "./layout-spec.ts";
import { site } from "./site.ts";
import type { SiteRecipeName, SiteRegionName } from "./site.ts";

export type RegionName = SiteRegionName;
export type RegionDefinition = RegionSpec;

export const regionDefinitions = site.regions;

/** The region definitions in declaration order. Order decides default assignment. */
export const regionList: readonly (readonly [RegionName, RegionDefinition])[] =
  Object.entries(site.regions) as [RegionName, RegionDefinition][];

export const regionNames: readonly RegionName[] = regionList.map(([name]) => name);

/** Regions set as one unwrapped (or curved) line; the compiler leaves their sources unhyphenated. */
export const singleLineRegions: ReadonlySet<string> = new Set(regionList
  .filter(([, definition]) => definition.mode === "line" || definition.mode === "ribbon")
  .map(([name]) => name));

export type ColumnDefinition = ColumnSpec<RegionName>;
export const columnDefinitions = site.columns;
export type ColumnName = keyof typeof site.columns;
export const columnList: readonly (readonly [ColumnName, ColumnDefinition])[] =
  Object.entries(site.columns) as [ColumnName, ColumnDefinition][];

export type StackDefinition = IntrinsicStackSpec<RegionName>;
export const stackDefinitions = site.stacks;
export type StackName = keyof typeof site.stacks;
export const stackList: readonly (readonly [StackName, StackDefinition])[] =
  Object.entries(site.stacks) as [StackName, StackDefinition][];

export type FlowDefinition = FlowSpec;
export const flowDefinitions: Readonly<Record<string, FlowSpec>> = site.flows ?? {};
export const flowList: readonly (readonly [string, FlowSpec])[] = Object.entries(flowDefinitions);

/** Each region's content pool, as the compiler and the collection describe it. */
export function regionTags(): Record<string, { tags: string[]; titleOf?: string }> {
  return Object.fromEntries(regionList.map(([name, definition]) => [
    name,
    { tags: [...definition.tags], ...(definition.titleOf ? { titleOf: definition.titleOf } : {}) },
  ]));
}

/** Each dynamic flow container's content pool, as the compiler and collection describe it. */
export function flowTags(): Record<string, { tags: string[] }> {
  return Object.fromEntries(flowList.map(([name, definition]) => [name, { tags: [...definition.tags] }]));
}
