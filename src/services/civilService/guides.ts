// Adapted from the xingce, shenlun, mianshi and review references of kaogong-skill.
// The upstream MIT notice ships in civil-service/kaogong-skill-LICENSE.txt.
import type { StudyAction } from '../chat/study.js'
import type { Message } from '../chat/types.js'
import methods from './methods.json' with { type: 'json' }

export const guideSource =
  'https://github.com/KeWang0622/kaogong-skill/tree/2af2115291bdd0f9973554e04102636f82984827/skills/kaogong/references'

export const civilGuides = {
  xingce:
    '行测先辨认题型。言语题用原文核对选项的对象和范围；判断推理列出前提与结论，必要时用反例排除选项。数量或资料题先写单位、基期和分母，再计算并检验数量级。',
  shenlun:
    '申论先确定身份、对象、材料范围和字数。批改时逐项列出材料证据、作答中对应的表述和可改写的一句话。对策须写清执行主体与具体动作，公文须符合受众与行文目的。分数仅作为练习估分。',
  mianshi:
    '结构化面试一次只问一题。考生回答后，围绕岗位职责、任务优先级或沟通对象追问一个决定，要求说明怎样落实。点评引用考生的具体表述，再请其重答一个薄弱环节。',
  review:
    '错题复盘以实际作答为依据，区分条件遗漏、概念混淆、计算或单位错误。只看到一个选项时先追问关键一步。每题留一个可执行的订正动作，复测时换材料并保留原考点。',
}

function matchMethod(text: string): keyof typeof methods | undefined {
  if (/^(?:C-Eval|LogiQA 2\.0) · /.test(text)) {
    return 'xingce'
  }
  if (
    /申论|公文|对策|归纳概括|written response|policy proposal|administrative writing/i.test(text)
  ) {
    return 'shenlun'
  }
  if (/面试|interview/i.test(text)) {
    return 'mianshi'
  }
  if (
    /行测|推理|数量关系|资料分析|言语理解|增长率|C-Eval|LogiQA|reasoning|aptitude|data analysis/i.test(
      text
    )
  ) {
    return 'xingce'
  }
  if (/错题|复盘|mistake review/i.test(text)) {
    return 'review'
  }
  return undefined
}

export function civilMethod(
  action: StudyAction | undefined,
  text: string,
  history: readonly Message[]
) {
  if (action === 'review') {
    return methods.review
  }
  if (action === 'dialogue' || action === 'dialogue-reply') {
    return methods.mianshi
  }
  let key = matchMethod(text)
  // A short answer or a hint continues the exercise on the visible branch.
  for (let i = history.length - 1; !key && i >= 0; i--) {
    const message = history[i]
    if (message.role === 'assistant' && message.studyTrack !== 'civil-service') {
      break
    }
    if (message.role === 'user') {
      key = matchMethod(message.content)
    }
  }
  return key ? methods[key] : ''
}
