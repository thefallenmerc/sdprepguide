"""Refresh the static practice catalog with python3 scripts/leetcode.py."""
import json
import re
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COURSE = ROOT / 'src/content/courses/dsa-daa'
RULES = json.loads((ROOT / 'scripts/leetcode-topics.json').read_text())
QUERY = ('{problemsetQuestionListV2(categorySlug:"",limit:100,skip:OFFSET)'
         '{totalLength questions{questionFrontendId title titleSlug difficulty paidOnly topicTags{slug}}}}')


def fetch(offset):
    query = urllib.parse.quote(QUERY.replace('OFFSET', str(offset)))
    with urllib.request.urlopen('https://leetcode.com/graphql?query=' + query, timeout=30) as response:
        return json.load(response)['data']['problemsetQuestionListV2']


def generate(page=fetch):
    questions = {}
    total = None
    while total is None or len(questions) < total:
        batch = page(len(questions))
        total = batch['totalLength']
        if not batch['questions']:
            raise ValueError('Incomplete LeetCode response')
        for q in batch['questions']:
            number = int(q['questionFrontendId'])
            if number in questions or q['difficulty'] not in ('EASY', 'MEDIUM', 'HARD'):
                raise ValueError(number)
            questions[number] = q

    tags = {i: {t['slug'] for t in q['topicTags']} for i, q in questions.items()}
    known = set.union(*tags.values())
    by_slug = {q['titleSlug']: i for i, q in questions.items()}
    chapters = {}
    used = set()
    for path in sorted(COURSE.glob('*/*.md')):
        body = path.read_text()
        rules = RULES[path.stem].split()
        # Chapter references come first, followed by hand-picked IDs and full tag sets.
        ids = [int(i) for i in re.findall(r'\bLC\s*#?(\d+)\b', body)]
        ids += [by_slug[s] for s in re.findall(r'leetcode.com/problems/([\w-]+)', body) if s in by_slug]
        ids += [int(r) for r in rules if r.isdigit()]
        matches = [set(r.split('+')) for r in rules if not r.isdigit()]
        for group in matches:
            if group - known:
                raise ValueError(group - known)
        ids += sorted(i for i, topics in tags.items() if any(m <= topics for m in matches))
        if not ids or set(ids) - questions.keys():
            raise ValueError((path, set(ids) - questions.keys()))
        chapters[path.stem] = dict(ids=list(dict.fromkeys(ids)), curated=not matches)
        used.update(ids)
    if chapters.keys() != RULES.keys():
        raise ValueError('Chapter mapping out of sync')
    problems = {i: dict(title=questions[i]['title'], slug=questions[i]['titleSlug'],
                        level=questions[i]['difficulty'].title(), premium=questions[i]['paidOnly'])
                for i in sorted(used)}
    output = ROOT / 'src/lib/leetcode.json'
    output.write_text(json.dumps(dict(chapters=chapters, problems=problems), ensure_ascii=False,
                                 indent=2) + '\n')
    print(len(chapters), 'chapters,', len(used), 'unique exercises,',
          sum(len(c['ids']) for c in chapters.values()), 'links')


if __name__ == '__main__':
    generate()
