"""练习题归并的内容与题号保护。"""
import unittest
from build_bank import practice_signature, add_practice_groups


def item(stem='下列哪一诗句没有反映古代农业丰收的场景（ ） 。', opts=('夏收', '春耕'), answer='B', **changes):
    return dict({'stem': stem, 'type': 'single', 'stemImages': [], 'material': None,
                 'options': [{'key': chr(65+i), 'text': text, 'images': []} for i, text in enumerate(opts)],
                 'answer': [answer]}, **changes)


class TestGroups(unittest.TestCase):
    def test_same_question(self):
        first = item(dedupId='first')
        other = item('下列哪一诗句没有反映古代农业丰收的场景？', dedupId='other')
        index = {'stats': {}}
        add_practice_groups(index, {'single': [first, other]})
        self.assertEqual(index['questionAliases'], {'other': 'first'})
        self.assertEqual(index['stats']['dedupQuestionCount'], 1)
        self.assertEqual(other['dedupId'], 'other')
        self.assertEqual(practice_signature(first), practice_signature(item(opts=('春耕', '夏收'), answer='A')))

    def test_different_questions(self):
        img = item()
        img['options'][1]['images'] = ['图一']
        for q in [img, item(stemImages=['图二']), item(answer='A'), item(type='multi'),
                  item(opts=('春耕', '夏收')), item(material={'text': '另一材料'}),
                  item('下列哪一诗句反映古代农业丰收的场景？')]:
            self.assertNotEqual(practice_signature(item()), practice_signature(q))
        for a,b in [('0.15', '015'), ('x²', 'x2'), ('3-2', '32'), ('甲（）乙', '甲乙（）')]:
            self.assertNotEqual(practice_signature(item(a)), practice_signature(item(b)))
