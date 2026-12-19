import unittest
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
        self.assertEqual(len(self.rows),86)
        for stage in PLAN:
            for child in stage['children']:
                self.assertEqual(decide(self.rows,''),('Todo',child))
                self.rows[child]['state']['name']='Done'
            self.assertEqual(decide(self.rows,''),('Done',stage['parent']))
            self.rows[stage['parent']]['state']['name']='Done'
        self.assertEqual(decide(self.rows,''),('complete',''))

    def test_hold(self):
        self.assertEqual(decide(self.rows,'KHA-21'),('hold','KHA-21'))
        self.rows['KHA-20']['state']['name']='Todo'
        self.assertEqual(decide(self.rows,''),('hold','KHA-21'))

    def test_resume(self):
        self.rows['KHA-21']['state']['name']='In Progress'
        self.assertEqual(decide(self.rows,'KHA-21'),('working','KHA-21'))
