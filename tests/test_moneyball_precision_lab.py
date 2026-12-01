import unittest
from moneyball_precision_lab import LEVELS, METHODS, bounds, interval_score, replay, summarize, observed_role, residual_distribution, paired_bootstrap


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
        self.assertEqual(len(s), len(METHODS))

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

    def test_role_is_observed_not_missing_as_zero(self):
        self.assertIsNone(observed_role('RB', [{'carries': 1}]*4))
        self.assertEqual(observed_role('WR', [{'targets': 10}]*4), 0)
        self.assertGreater(observed_role('WR', [{'targets': 2}, {'targets': 10}, {'targets': 2}]), 0)

    def test_personal_history_changes_distribution(self):
        past = [dict(season=2025, week=1+i//4, player_id=str(i%4),
                     adaptive_ensemble=10, actual=10+(8 if i%4==0 else -2),
                     role_volatility=0.1) for i in range(40)]
        row = dict(season=2025, player_id='0', adaptive_ensemble=10, role_volatility=0.1)
        r = residual_distribution(past,row,'personal',4)
        self.assertEqual(r['personal_n'],10)
        self.assertNotEqual(r['intervals'][50],residual_distribution(past,dict(row,player_id='1'),'personal',4)['intervals'][50])

    def test_paired_bootstrap_reproducible(self):
        rows = replay(fixture(),4)
        self.assertEqual(paired_bootstrap(rows,draws=20),paired_bootstrap(rows,draws=20))

    def test_shadow_display_matches_reference_and_is_optional(self):
        from moneyball_precision_lab import shadow_precision
        from moneyball8_learning_view import attach_precision
        rows=[dict(season=2025,week=1+i//20,player_id=str(i%20),position='WR',
                   actual=10+i%4,adaptive_ensemble=10.0) for i in range(160)]
        shadow=dict(status='ARCHIVED_PREGAME_SHADOW',productionAuthorized=False,season=2025,targetWeek=9,
                    referenceVintage='v',generatedAt='2025-01-01T00:00:00+00:00',
                    bySleeper={'1':dict(position='WR',gsisId='1',adaptive=10.0)})
        p=shadow_precision(rows,shadow,'hash')
        row=dict(position='WR',state='CONDITIONAL_REFERENCE_ONLY',adaptiveReference=10.0)
        view=dict(bySleeper={'1':row})
        self.assertEqual(attach_precision(view,shadow,{'precisionResearch':p},'wrong'),0)
        self.assertNotIn('precisionResearch',row)
        self.assertEqual(attach_precision(view,shadow,{'precisionResearch':p},'hash'),1)
        self.assertFalse(row['precisionResearch']['decisionAuthorized'])
        self.assertEqual(row['adaptiveReference'],10.0)
        row.pop('precisionResearch')
        row['state']='EXCLUDED_BYE'
        self.assertEqual(attach_precision(view,shadow,{'precisionResearch':p},'hash'),0)

    def test_snap_feature_no_same_week_or_missing_as_zero(self):
        from moneyball_precision_lab import snap_feature
        prior=[dict(week=1,share=.8),dict(week=2,share=.9),dict(week=4,share=.8),dict(week=5,share=0)]
        a=snap_feature(prior,5)
        self.assertEqual(a,snap_feature(prior[:-1],5))
        self.assertEqual(a['gap'],1)
        self.assertIsNone(snap_feature(prior,3))

    def test_interval_score(self):
        self.assertAlmostEqual(interval_score(10, 8, 12, 80), 4)
        self.assertAlmostEqual(interval_score(14, 8, 12, 80), 24)


if __name__ == '__main__':
    unittest.main()
