export function tableTemplate(columns: number, rows: number): string {
  const row = (cell: (index: number) => string) =>
    `| ${Array.from({ length: columns }, (_, index) => cell(index)).join(" | ")} |`;
  const header = row(index => `Column ${index + 1}`);
  const separator = row(() => "---");
  const body = Array.from({ length: rows }, () => row(() => " ")).join("\n");
  return `\n${header}\n${separator}\n${body}\n`;
}

export function codeFenceTemplate(language: string): string {
  if (language === "mermaid") {
    return "\n```mermaid\ngraph TD\n  A[Start] --> B[End]\n```\n";
  }
  if (language === "plantuml") {
    return "\n```plantuml\n@startuml\nAlice -> Bob: Hello\n@enduml\n```\n";
  }
  return `\n\`\`\`${language}\n\n\`\`\`\n`;
}
