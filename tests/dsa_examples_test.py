"""Execute published Python examples and compare them with independent small oracles.

Run: python3 -m unittest discover -s tests -p '*_test.py'
"""
from collections import Counter
from itertools import combinations, product
from pathlib import Path
import bisect
import re
import unittest

CONTENT = Path(__file__).resolve().parents[1] / 'src/content/courses/dsa-daa'


def load_examples(path):
    namespace = {}
    text = (CONTENT / path).read_text()
    blocks = re.findall(r'```python\n(.*?)\n```', text, re.S)
    if not blocks:
        raise AssertionError(f'No executable examples in {path}')
    for block in blocks:
        exec(compile(block, str(path), 'exec'), namespace)
    return namespace


def components(n, edges, removed_vertex=None):
    adjacency = [set() for _ in range(n)]
    for u, v in edges:
        if removed_vertex not in (u, v):
            adjacency[u].add(v)
            adjacency[v].add(u)
    unseen = set(range(n)) - {removed_vertex}
    count = 0
    while unseen:
        count += 1
        todo = [unseen.pop()]
        while todo:
            for v in adjacency[todo.pop()] & unseen:
                unseen.remove(v)
                todo.append(v)
    return count


def trail_exists(n, edges):
    def visit(u, used):
        if len(used) == len(edges):
            return True
        return any(visit(v, used | {i}) for i, (a, v) in enumerate(edges)
                   if a == u and i not in used)
    return any(visit(u, set()) for u in range(n))


class PublishedExamples(unittest.TestCase):
    def test_lower_bound(self):
        fn = load_examples('analysis-and-design/correctness-invariants-and-induction.md')['lower_bound']
        for n in range(6):
            for values in product(range(3), repeat=n):
                values = sorted(values)
                for target in range(-1, 4):
                    self.assertEqual(fn(values, target), bisect.bisect_left(values, target))

    def test_partition(self):
        fn = load_examples('arrays-and-strings/sorting-partitioning-and-selection.md')['sort_colors']
        for n in range(8):
            for values in product(range(3), repeat=n):
                actual = list(values)
                fn(actual)
                self.assertEqual(actual, sorted(values))

    def test_subset_sum_signed_and_duplicates(self):
        fn = load_examples('advanced-topics/meet-in-the-middle.md')['has_subset_sum']
        for n in range(6):
            for values in product((-2, 0, 3), repeat=n):
                possible = {sum(values[i] for i in range(n) if mask & (1 << i))
                            for mask in range(1 << n)}
                for target in range(-5, 8):
                    self.assertEqual(fn(values, target), target in possible)

    def test_bridges_and_cut_vertices(self):
        fn = load_examples('graphs/bridges-and-articulation-points.md')['critical_connections']
        cases = []
        for n in range(1, 5):
            possible = list(combinations(range(n), 2))
            for mask in range(1 << len(possible)):
                cases.append((n, [e for i, e in enumerate(possible) if mask & (1 << i)]))
        cases += [(3, [(0, 1), (0, 1), (1, 2), (2, 2)]), (0, [])]
        for n, edges in cases:
            count = components(n, edges)
            expected_edges = {i for i in range(len(edges))
                              if components(n, edges[:i] + edges[i+1:]) > count}
            expected_vertices = {u for u in range(n) if components(n, edges, u) > count}
            bridges, cuts = fn(n, edges)
            self.assertEqual(set(bridges), expected_edges)
            self.assertEqual(cuts, expected_vertices)

    def test_eulerian_directed_multigraphs(self):
        fn = load_examples('graphs/eulerian-paths-and-hierholzer.md')['eulerian_trail']
        possible = list(product(range(3), repeat=2))
        for count in range(5):
            for edges in product(possible, repeat=count):
                route = fn(3, edges)
                self.assertEqual(route is not None, trail_exists(3, edges), edges)
                if route is not None:
                    self.assertEqual(len(route), len(edges) + 1)
                    self.assertEqual(Counter(zip(route, route[1:])), Counter(edges))
        self.assertIsNone(fn(4, [(0, 1), (1, 0), (2, 3), (3, 2)]))

    def test_vertex_cover_guarantee(self):
        fn = load_examples('analysis-and-design/approximation-and-branch-and-bound.md')['vertex_cover_2approx']
        for n in range(1, 6):
            possible = list(combinations(range(n), 2))
            for mask in range(1 << len(possible)):
                edges = [e for i, e in enumerate(possible) if mask & (1 << i)]
                cover = fn(n, edges)
                self.assertTrue(all(u in cover or v in cover for u, v in edges))
                optimum = min(bits.bit_count() for bits in range(1 << n)
                              if all(bits & (1 << u) or bits & (1 << v) for u, v in edges))
                self.assertLessEqual(len(cover), 2 * optimum)

    def test_practice_numeric_answers(self):
        values = [2, -1, 2, 1, -2]
        self.assertEqual(sum(sum(values[i:j]) == 2 for i in range(5)
                             for j in range(i+1, 6)), 4)
        values = [3, 9, 7, 3]
        self.assertEqual(min(abs(sum(values) - 2 * sum(pair))
                             for pair in combinations(values, 2)), 2)


if __name__ == '__main__':
    unittest.main()
