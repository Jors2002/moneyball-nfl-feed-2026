import unittest
from moneyball_precision_lab import LEVELS, bounds, interval_score, replay, summarize


def fixture():
    return [dict(season=2025, week=w, player_id=str(i), position='WR',
                 feature_through_week=w-1, adaptive_ensemble=10+i,
                 actual=10+i+(-1 if i % 2 else 1)*(1+i))
            for w in range(1, 6) for i in range(6)]


class PrecisionTests(unittest.TestCase):
    def test_symmetric_legacy_rank(self):
        self.assertEqual(bounds(10, [-1, 2, 3, 4, 5], 80, 'symmetric'), (5, 15))

    def test_same_week_no_leak(self):
        rows = fixture()
        before = [r['intervals'] for r in replay(rows, 4) if r['week'] == 3]
        for r in rows:
            if r['week'] == 3:
                r['actual'] += 100
        after = [r['intervals'] for r in replay(rows, 4) if r['week'] == 3]
        self.assertTrue(before)
        self.assertEqual(before, after)

    def test_nested(self):
        for r in replay(fixture(), 4):
            for x, y in zip(LEVELS, LEVELS[1:]):
                self.assertLessEqual(r['intervals'][y][0], r['intervals'][x][0])
                self.assertGreaterEqual(r['intervals'][y][1], r['intervals'][x][1])

    def test_fallback_and_matched(self):
        rows = replay(fixture(), 6)
        self.assertTrue(any(r['fallback'] for r in rows))
        s = summarize(rows)
        self.assertEqual(len({r['n'] for r in s}), 1)
        self.assertEqual(len(s), 3)

    def test_leak_and_duplicate(self):
        rows = fixture()
        with self.assertRaises(ValueError):
            replay(rows + [rows[0]], 4)
        rows[0]['feature_through_week'] = rows[0]['week']
        with self.assertRaises(ValueError):
            replay(rows, 4)

    def test_missing_not_zero(self):
        rows = fixture()
        rows[0]['actual'] = None
        with self.assertRaises(ValueError):
            replay(rows, 4)

    def test_interval_score(self):
        self.assertAlmostEqual(interval_score(10, 8, 12, 80), 4)
        self.assertAlmostEqual(interval_score(14, 8, 12, 80), 24)


if __name__ == '__main__':
    unittest.main()
