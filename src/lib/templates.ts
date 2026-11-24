import type { TemplateParam } from "./types";

export function templateParamKeys(body: string): string[] {
  const keys: string[] = [];
  for (const match of body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) {
    const key = match[1];
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}

export function renderTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, key: string) => {
    const value = values[key]?.trim();
    return value ? value : `{{${key}}}`;
  });
}

export function missingTemplateKeys(body: string, values: Record<string, string>): string[] {
  return templateParamKeys(body).filter((key) => !values[key]?.trim());
}

export function orderedTemplateValues(
  params: TemplateParam[],
  values: Record<string, string>,
): string[] {
  return [...params]
    .sort((a, b) => Number(a.key) - Number(b.key))
    .map((param) => values[param.key]?.trim() ?? "");
}
