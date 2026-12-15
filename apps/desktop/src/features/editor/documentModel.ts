export type DocumentStructureItem = {
  id: string;
  label: string;
  level: number;
  position: number;
};

export function extractDocumentStructure(markdownContent: string): DocumentStructureItem[] {
  const items: DocumentStructureItem[] = [];
  let offset = 0;

  markdownContent.split("\n").forEach((line, index) => {
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const label = headingMatch[2].trim();
      if (label) {
        items.push({
          id: `heading-${index}-${offset}`,
          label,
          level: headingMatch[1].length,
          position: offset,
        });
      }
    }
    offset += line.length + 1;
  });
  return items;
}
