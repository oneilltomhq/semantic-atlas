#!/usr/bin/env python3
"""
Extract features from Notion GDPR export for project idea mining.

Outputs: data/notion_features.jsonl
Each record contains:
  - id: unique identifier
  - path: relative path from export root
  - workspace: email/workspace name
  - file_type: md or csv
  - title: extracted title
  - word_count: body word count
  - line_count: total lines
  - headings: list of H1/H2 headings
  - has_code: boolean
  - has_todos: boolean
  - has_links: boolean (external URLs)
  - tags: from frontmatter or CSV
  - created_time: if found
  - depth: folder nesting depth
  - folder_path: parent folders as breadcrumb
  - preview: first ~300 chars of content
  - full_text: full content (for scoring)
"""

import json
import re
import csv
from pathlib import Path
from datetime import datetime

NOTION_ROOT = Path("/app/old_projects/gdpr/notion")
OUTPUT_FILE = Path("/app/data/notion_features.jsonl")


def extract_frontmatter(content: str) -> tuple[dict, str]:
    """Extract YAML-like frontmatter from Notion markdown."""
    lines = content.split('\n')
    frontmatter = {}
    body_start = 0
    
    # Notion uses "Key: Value" format after the title
    for i, line in enumerate(lines):
        if i == 0 and line.startswith('# '):
            continue
        if not line.strip():
            continue
        # Match "Key: Value" patterns (common Notion frontmatter)
        match = re.match(r'^([A-Za-z][A-Za-z\s]+):\s*(.+)$', line)
        if match:
            key = match.group(1).strip().lower().replace(' ', '_')
            value = match.group(2).strip()
            frontmatter[key] = value
            body_start = i + 1
        else:
            # No more frontmatter
            break
    
    body = '\n'.join(lines[body_start:])
    return frontmatter, body


def extract_title_from_filename(filename: str) -> str:
    """Extract title from Notion filename (removes UUID suffix)."""
    # Pattern: "Title abc123def456.md" -> "Title"
    name = Path(filename).stem
    # Remove 32-char hex UUID at end
    match = re.match(r'^(.+?)\s+[a-f0-9]{32}$', name)
    if match:
        return match.group(1)
    return name


def extract_headings(content: str) -> list[str]:
    """Extract H1 and H2 headings."""
    headings = []
    for line in content.split('\n'):
        if line.startswith('# '):
            headings.append(line[2:].strip())
        elif line.startswith('## '):
            headings.append(line[3:].strip())
    return headings[:10]  # Limit to first 10


def count_words(text: str) -> int:
    """Count words in text, excluding code blocks."""
    # Remove code blocks
    text = re.sub(r'```[\s\S]*?```', '', text)
    text = re.sub(r'`[^`]+`', '', text)
    words = re.findall(r'\b\w+\b', text)
    return len(words)


def has_code_blocks(content: str) -> bool:
    return '```' in content


def has_todos(content: str) -> bool:
    return bool(re.search(r'- \[[ x]\]', content))


def has_external_links(content: str) -> bool:
    return bool(re.search(r'https?://', content))


def get_preview(content: str, max_chars: int = 500) -> str:
    """Get first N chars, excluding frontmatter-like lines."""
    lines = []
    for line in content.split('\n'):
        # Skip frontmatter lines
        if re.match(r'^[A-Za-z][A-Za-z\s]+:\s*', line):
            continue
        lines.append(line)
    
    text = '\n'.join(lines).strip()
    if len(text) > max_chars:
        return text[:max_chars] + '...'
    return text


def parse_notion_date(date_str: str) -> str | None:
    """Parse Notion date format to ISO."""
    if not date_str:
        return None
    # "November 3, 2024 11:52 AM" format
    try:
        dt = datetime.strptime(date_str, "%B %d, %Y %I:%M %p")
        return dt.isoformat()
    except ValueError:
        pass
    # Try other formats
    for fmt in ["%B %d, %Y", "%Y-%m-%d"]:
        try:
            dt = datetime.strptime(date_str, fmt)
            return dt.isoformat()
        except ValueError:
            continue
    return None


def process_markdown(path: Path) -> dict | None:
    """Process a single markdown file."""
    try:
        content = path.read_text(encoding='utf-8')
    except Exception as e:
        print(f"  Error reading {path}: {e}")
        return None
    
    rel_path = path.relative_to(NOTION_ROOT)
    parts = list(rel_path.parts)
    workspace = parts[0] if parts else "unknown"
    
    # Extract title from first H1 or filename
    title = None
    for line in content.split('\n')[:5]:
        if line.startswith('# '):
            title = line[2:].strip()
            break
    if not title:
        title = extract_title_from_filename(path.name)
    
    frontmatter, body = extract_frontmatter(content)
    
    return {
        "id": f"notion:{path.stem}",
        "path": str(rel_path),
        "workspace": workspace,
        "file_type": "md",
        "title": title,
        "word_count": count_words(body),
        "line_count": len(content.split('\n')),
        "headings": extract_headings(content),
        "has_code": has_code_blocks(content),
        "has_todos": has_todos(content),
        "has_links": has_external_links(content),
        "tags": frontmatter.get("tags", "").split(", ") if frontmatter.get("tags") else [],
        "created_time": parse_notion_date(frontmatter.get("created_time", "")),
        "depth": len(parts) - 1,  # Exclude workspace
        "folder_path": "/".join(parts[1:-1]) if len(parts) > 2 else "",
        "preview": get_preview(body),
        "full_text": content[:5000],  # Limit for scoring
    }


def process_csv(path: Path) -> list[dict]:
    """Process a CSV database export (returns multiple records)."""
    # Skip _all.csv files (duplicates with more columns)
    if path.name.endswith('_all.csv'):
        return []
    
    try:
        with open(path, encoding='utf-8') as f:
            reader = csv.DictReader(f)
            rows = list(reader)
    except Exception as e:
        print(f"  Error reading {path}: {e}")
        return []
    
    if not rows:
        return []
    
    rel_path = path.relative_to(NOTION_ROOT)
    parts = list(rel_path.parts)
    workspace = parts[0] if parts else "unknown"
    db_name = extract_title_from_filename(path.name)
    
    records = []
    for i, row in enumerate(rows):
        name = row.get('Name', row.get('name', f'Row {i+1}'))
        if not name or not name.strip():
            continue
        
        # Combine all columns into full text
        full_text = ' '.join(str(v) for v in row.values() if v)
        
        tags = []
        if 'Tags' in row and row['Tags']:
            tags = [t.strip() for t in row['Tags'].split(',') if t.strip()]
        
        created_time = None
        if 'Created time' in row:
            created_time = parse_notion_date(row['Created time'])
        
        records.append({
            "id": f"notion-csv:{path.stem}:{i}",
            "path": str(rel_path),
            "workspace": workspace,
            "file_type": "csv",
            "title": name.strip(),
            "db_name": db_name,
            "word_count": len(full_text.split()),
            "line_count": 1,
            "headings": [],
            "has_code": False,
            "has_todos": False,
            "has_links": 'http' in full_text.lower(),
            "tags": tags,
            "created_time": created_time,
            "depth": len(parts) - 1,
            "folder_path": "/".join(parts[1:-1]) if len(parts) > 2 else "",
            "preview": full_text[:500],
            "full_text": full_text[:2000],
        })
    
    return records


def main():
    print("=" * 60)
    print("EXTRACTING NOTION FEATURES")
    print("=" * 60)
    
    md_files = list(NOTION_ROOT.glob("**/*.md"))
    csv_files = [f for f in NOTION_ROOT.glob("**/*.csv") if not f.name.endswith('_all.csv')]
    
    print(f"Found {len(md_files)} markdown files")
    print(f"Found {len(csv_files)} CSV files (excluding _all.csv)")
    
    records = []
    
    print("\nProcessing markdown files...")
    for path in md_files:
        record = process_markdown(path)
        if record:
            records.append(record)
    
    print(f"  → {len(records)} markdown records")
    
    print("\nProcessing CSV files...")
    csv_count = 0
    for path in csv_files:
        csv_records = process_csv(path)
        records.extend(csv_records)
        csv_count += len(csv_records)
    
    print(f"  → {csv_count} CSV records")
    print(f"\nTotal: {len(records)} records")
    
    # Stats
    print("\n" + "=" * 40)
    print("STATS")
    print("=" * 40)
    
    workspaces = {}
    for r in records:
        ws = r['workspace']
        workspaces[ws] = workspaces.get(ws, 0) + 1
    for ws, count in workspaces.items():
        print(f"  {ws}: {count}")
    
    word_counts = [r['word_count'] for r in records]
    word_counts.sort()
    p50 = word_counts[len(word_counts) // 2]
    p90 = word_counts[int(len(word_counts) * 0.9)]
    print(f"\nWord count - P50: {p50}, P90: {p90}, Max: {max(word_counts)}")
    
    with_code = sum(1 for r in records if r['has_code'])
    with_todos = sum(1 for r in records if r['has_todos'])
    with_links = sum(1 for r in records if r['has_links'])
    print(f"Has code: {with_code} ({100*with_code//len(records)}%)")
    print(f"Has todos: {with_todos} ({100*with_todos//len(records)}%)")
    print(f"Has links: {with_links} ({100*with_links//len(records)}%)")
    
    # Write output
    OUTPUT_FILE.parent.mkdir(exist_ok=True)
    with open(OUTPUT_FILE, 'w') as f:
        for r in records:
            f.write(json.dumps(r) + '\n')
    
    print(f"\n✓ Wrote {len(records)} records to {OUTPUT_FILE}")


if __name__ == "__main__":
    main()
