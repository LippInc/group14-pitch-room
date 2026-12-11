"""Regression cases for lost answers, false completion and mixed study data."""
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from records import register_records


class StudyRecordsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        (root / 'C01.jsonl').write_text('{"type":"phase1_end"}\n', encoding='utf-8')
        app = FastAPI()
        register_records(app, root, 'practice')
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def send(self, kind, event_id, **values):
        event = dict(type=kind, run_id='run1', event_id=event_id, **values)
        return self.client.post('/api/log', json=dict(participant='C01', mode='practice', event=event))

    def test_no_consent_no_session_in_either_phase(self):
        for kind in ['phase1_start', 'session_start']:
            response = self.send(kind, 'start', consent_checked=False, headset_checked=True)
            self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.get('/api/logs').json(), [])

    def test_incomplete_or_blank_answers_cannot_finish(self):
        self.send('phase1_start', 'start', consent_checked=True, order=['C1', 'C2'])
        self.assertEqual(self.send('phase1_answer', 'empty', clip='C1', choice='other',
                                   own_words=' ').status_code, 422)
        self.send('phase1_answer', 'first', clip='C1', choice='unsure')
        self.assertEqual(self.send('phase1_end', 'end').status_code, 422)

    def test_retry_after_lost_acknowledgement_is_safe(self):
        self.send('session_start', 'start', consent_checked=True, headset_checked=True)
        self.send('session_end', 'end', pitch_presented=True)
        self.assertEqual(self.send('survey_end', 'done').status_code, 422)
        for _ in range(2):
            saved = self.send('survey_answers', 'answers', sus_score=50)
            self.assertEqual(saved.json()['event_id'], 'answers')
        self.assertEqual(self.send('survey_end', 'done').status_code, 200)
        saved = self.client.get('/api/log/C01').json()
        self.assertEqual([e['type'] for e in saved],
                         ['session_start', 'session_end', 'survey_answers', 'survey_end'])

    def test_archived_and_practice_sessions_never_become_study_runs(self):
        self.send('phase1_start', 'start', consent_checked=True, order=['C1'])
        self.assertEqual(self.client.get('/api/logs?mode=study').json(), [])
        self.assertEqual(self.client.get('/api/log/C01?mode=legacy').json(), [{'type':'phase1_end'}])
        self.assertEqual(self.client.get('/api/log/C01').json()[0]['mode'], 'practice')
        self.assertEqual(self.client.delete('/api/log/C01?mode=legacy').status_code, 422)
