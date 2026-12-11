"""Append-only study records. Existing unlabelled files are read-only."""
import json
import os
import re
import threading
import time
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

class Record(BaseModel):
    participant: str
    event: dict
    mode: str


def require(condition, detail):
    if not condition:
        raise HTTPException(422, detail)


def validate_research(event, run):
    if event['type'] == 'observer_note':
        require(event.get('category') in ('turn', 'misheard', 'other'), 'Choose an observation type.')
        require(isinstance(event.get('note'), str) and event['note'].strip(), 'Enter a note.')
        return
    require(event['type'] == 'coding', 'Unknown research record.')
    answer_id = event.get('answer_id')
    answer = next((e for e in run if e['event_id'] == answer_id and
                   e['type'] in ('phase1_answer', 'replay_answer')), None)
    require(answer, 'Select an answer from this run.')
    votes = {e['coder']: e for e in run if e['type'] == 'coding' and e['answer_id'] == answer_id}
    require(event.get('coder') in ('A', 'B', 'final'), 'Choose a reviewer.')
    require(event.get('code') in ('clear', 'ambiguous', 'misleading'), 'Choose a code.')
    require(event['coder'] not in votes, 'This reviewer already saved a code.')
    if event['coder'] == 'final':
        require('A' in votes and 'B' in votes, 'Both reviewers must finish first.')
        if answer['type'] == 'replay_answer' and event['code'] != 'clear':
            require(event.get('misread_cause') in ('cue', 'selection', 'unsure'), 'Choose a cause.')
    else:
        require('final' not in votes, 'This reading already has an agreed code.')


def validate_event(event, run):
    kind = event['type']
    if kind in ('phase1_start', 'session_start'):
        require(not run, 'This run has already started.')
        require(event.get('consent_checked') is True, 'Confirm consent first.')
        if kind == 'phase1_start':
            require(isinstance(event.get('order'), list) and event['order'], 'Missing clip order.')
        if kind == 'session_start':
            require(event.get('headset_checked') is True, 'Check the headset first.')
        return
    require(run, 'No consent record for this run.')
    require(kind not in ('observer_note', 'coding'), 'Use the research form.')
    require(kind.startswith('phase1_') == (run[0]['type'] == 'phase1_start'),
            'This answer belongs to a different study phase.')
    if kind.startswith(('replay_', 'survey_')):
        require(any(e['type'] == 'session_end' and e.get('pitch_presented') for e in run),
                'Finish the pitch first.')
    if kind in ('phase1_answer', 'replay_answer'):
        require(event.get('choice') and (event['choice'] not in ('other', 'free')
                or str(event.get('own_words') or '').strip()), 'Missing interpretation.')
    if kind == 'phase1_end':
        actual = {e['clip'] for e in run if e['type'] == 'phase1_answer'}
        require(actual and actual == set(run[0]['order']), 'Missing clip answers.')
    if kind == 'replay_end':
        start = max((i for i, e in enumerate(run) if e['type'] == 'replay_start'), default=-1)
        require(start >= 0, 'No replay started.')
        actual = {e['moment'] for e in run[start:] if e['type'] == 'replay_answer'}
        require(actual and actual == set(range(1, len(run[start]['moments']) + 1)), 'Missing replay answers.')
    if kind == 'survey_end':
        require(any(e['type'] == 'survey_answers' for e in run), 'Missing survey answers.')


def register_records(app: FastAPI, root: Path, active: str):
    lock = threading.Lock()

    def folder(mode):
        require(mode in ('study', 'practice', 'legacy'), 'Unknown session type.')
        return root if mode == 'legacy' else root / mode

    def path_for(pid, mode):
        require(re.fullmatch(r'[\w-]{1,64}', pid), 'Use a participant number without spaces.')
        return folder(mode) / f'{pid}.jsonl'

    def events(path):
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines() if line.strip()]

    def append(record, research=False):
        require(record.mode in ('practice', 'study'), 'Older records are read-only.')
        require(research or record.mode == active, 'Server mode changed. Return to Start.')
        path = path_for(record.participant, record.mode)
        event = record.event.copy()
        if research:
            event.setdefault('event_id', uuid4().hex)
        for key in ('type', 'run_id', 'event_id'):
            require(isinstance(event.get(key), str) and event[key], f'Missing {key}.')
        with lock:
            previous = events(path)
            run = [e for e in previous if e['run_id'] == event['run_id']]
            # Retrying after a lost response must not duplicate a saved answer.
            existing = next((e for e in run if e['event_id'] == event['event_id']), None)
            if existing:
                require(existing['type'] == event['type'], 'Event ID already used.')
                return existing
            if research:
                require(run, 'No session for this participant.')
                validate_research(event, run)
            else:
                validate_event(event, run)
            now = time.time()
            event.update(participant=record.participant, server_time=now, mode=record.mode)
            if research:
                event['t'] = round(now * 1000)
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('a', encoding='utf-8') as f:
                f.write(json.dumps(event, ensure_ascii=False) + '\n')
                f.flush()
                os.fsync(f.fileno())
            return event

    @app.post('/api/log')
    def write_log(record: Record):
        event = append(record)
        return {'ok': True, 'event_id': event['event_id']}

    @app.post('/api/research')
    def research(record: Record):
        return append(record, research=True)

    @app.get('/api/log/{participant}')
    def read_log(participant: str, mode: str = active):
        path = path_for(participant, mode)
        with lock:
            if not path.exists():
                raise HTTPException(404, 'No session for this participant.')
            return events(path)

    @app.get('/api/logs')
    def list_logs(mode: str = active):
        return sorted(p.stem for p in folder(mode).glob('*.jsonl'))

    @app.delete('/api/log/{participant}')
    def delete_log(participant: str, mode: str):
        require(mode == active, 'Only sessions in the current mode can be removed.')
        path = path_for(participant, mode)
        with lock:
            if not path.exists():
                raise HTTPException(404, 'No session for this participant.')
            dest = root / 'deleted' / mode / f'{path.stem}-{time.time_ns()}.jsonl'
            dest.parent.mkdir(parents=True, exist_ok=True)
            path.replace(dest)
            return {'ok': True, 'moved_to': str(dest.relative_to(root.parent))}
