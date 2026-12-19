import unittest, os, subprocess, tempfile
from pathlib import Path
from unittest.mock import patch
import claude_worker as w

class ClaudeTests(unittest.TestCase):
    def test_subscription(self):
        with patch.dict(os.environ,{'ANTHROPIC_API_KEY':'no','GH_TOKEN':'no','LINEAR_API_KEY':'no','CLAUDE_CODE_OAUTH_TOKEN':'yes'}),patch.object(w.subprocess,'run') as run:
            run.return_value.returncode=0
            run.return_value.stdout='{"result":"READY_FOR_CI"}'
            w.run_cli('test')
            env=run.call_args.kwargs['env']
            self.assertEqual(env['CLAUDE_CODE_OAUTH_TOKEN'],'yes')
            self.assertFalse({'GH_TOKEN','LINEAR_API_KEY','ANTHROPIC_API_KEY'} & env.keys())
            run.return_value.returncode=1
            with self.assertRaises(w.Hold):
                w.run_cli('test')

    def test_ci(self):
        with patch.object(w,'gh') as gh:
            run=dict(id=1,workflow_id=2,head_sha='abc',status='in_progress',path='.github/workflows/tezroq-verify.yml')
            gh.return_value={'workflow_runs':[run]}
            self.assertEqual(w.ci('different'),'pending')
            self.assertEqual(w.ci('abc'),'pending')
            run.update(status='completed',conclusion='failure')
            self.assertEqual(w.ci('abc'),'failed')
            run.update(conclusion='success')
            self.assertEqual(w.ci('abc'),'success')

    def test_pr_merge(self):
        rows={'KHA-21':dict(state={'name':'In Progress'},title='test')}
        state=dict(head='abc',base='base',sent=0)
        pr=dict(head={'repo':{'full_name':w.REPO},'sha':'abc'},base={'ref':'main'},number=1,state='open',draft=False,mergeable=True)
        with patch.object(w,'snapshot',return_value=rows),patch.object(w,'ci',return_value='success'),patch.object(w,'gh') as gh:
            gh.side_effect=[[pr],pr,{'sha':'base'},[],{'merged':True}]
            w.work(rows,'KHA-21',state,None)
            gh.assert_called_with('pulls/1/merge','PUT',sha='abc',merge_method='squash')
            gh.side_effect=[[pr],pr,{'sha':'new'}]
            with self.assertRaises(w.Hold):
                w.work(rows,'KHA-21',state,None)
            pr['head']['sha']='other'
            gh.side_effect=[[pr]]
            with self.assertRaises(w.Hold):
                w.work(rows,'KHA-21',state,None)

    def test_hold(self):
        with tempfile.TemporaryDirectory() as folder:
            mark=Path(folder)/'current'
            mark.write_text('KHA-21')
            rows={'KHA-21':dict(state={'name':'In Progress'})}
            with patch.object(w,'MARKER',mark),patch.object(w,'snapshot',return_value=rows),patch.object(w,'decide',return_value=('working','KHA-21')),patch.object(w,'work',side_effect=w.Hold('limit')),patch.object(w,'comment'),patch.object(w,'change') as change:
                w.tick()
                change.assert_called_once_with(rows['KHA-21'],'Backlog')
