import unittest
import json, tempfile
from pathlib import Path
from unittest import mock
import dispatch
from dispatch import PLAN, decide

class Queue(unittest.TestCase):
    def setUp(self):
        self.rows = {}
        for stage in PLAN:
            p = stage['parent']
            self.rows[p] = {'state':{'name':'Backlog'}}
            for c in stage['children']:
                self.rows[c] = {'state':{'name':'Backlog'},'parent':{'identifier':p}}

    def test_all(self):
        self.assertEqual(len(self.rows),105)
        for stage in PLAN:
            for child in stage['children']:
                self.assertEqual(decide(self.rows,''),('Todo',child))
                self.rows[child]['state']['name']='Done'
            self.assertEqual(decide(self.rows,''),('Done',stage['parent']))
            self.rows[stage['parent']]['state']['name']='Done'
        self.assertEqual(decide(self.rows,''),('complete',''))

    def test_hold(self):
        self.rows['KHA-20']['state']['name']='Todo'
        self.assertEqual(decide(self.rows,''),('hold','KHA-21'))
        self.assertEqual(decide(self.rows,'KHA-21'),('hold','KHA-21'))

    def test_retry(self):
        # The agent returned the dispatched issue to Backlog.
        self.assertEqual(decide(self.rows,'KHA-21'),('retry','KHA-21'))
        self.rows['KHA-21']['state']['name']='Canceled'
        self.assertEqual(decide(self.rows,'KHA-21'),('hold','KHA-21'))

    def test_resume(self):
        self.rows['KHA-21']['state']['name']='In Progress'
        self.assertEqual(decide(self.rows,'KHA-21'),('working','KHA-21'))

class Retry(unittest.TestCase):
    def test_limit(self):
        with tempfile.TemporaryDirectory() as d, \
             mock.patch.object(dispatch, 'RETRIES', Path(d)/'retries.json'), \
             mock.patch.object(dispatch, 'change') as change, \
             mock.patch.object(dispatch, 'comment') as comment:
            rows = {'KHA-53': {'id': 'x'}}
            for _ in range(dispatch.MAX_RETRIES + 3):
                dispatch.retry(rows, 'KHA-53')
            self.assertEqual(change.call_count, dispatch.MAX_RETRIES)
            self.assertEqual(comment.call_count, 1)
            self.assertEqual(json.loads((Path(d)/'retries.json').read_text())['KHA-53'], dispatch.MAX_RETRIES + 1)
