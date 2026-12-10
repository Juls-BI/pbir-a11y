import { isVisualGroup } from "./rulesEngine";
import type { AnalysisResult } from "./rulesEngine";

// Power BI's default group name: "Group" optionally followed by a number.
const DEFAULT_GROUP_NAME = /^\s*group\s*\d*\s*$/i;

export function isDefaultGroupName(name: string | null | undefined): boolean {
  return name != null && DEFAULT_GROUP_NAME.test(name);
}

export interface DefaultGroupName {
  pageName: string;
  groupName: string;
}

/** Advisory only: lists groups still using a default Selection pane name. Never scored. */
export function findDefaultGroupNames(data: AnalysisResult): DefaultGroupName[] {
  return data.pages.flatMap((page) =>
    page.visuals
      .filter((v) => isVisualGroup(v.visual) && isDefaultGroupName(v.visual.groupDisplayName))
      .map((v) => ({
        pageName: page.page.displayName,
        groupName: (v.visual.groupDisplayName ?? "").trim(),
      })),
  );
}
