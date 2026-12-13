import type { TranslationKey } from '../../i18n/index.js'
import { civilGuides, civilMethod } from '../civilService/guides.js'
import type { Message } from './types.js'
import { mockScore, mockTitle, studyReplyText } from './mockExam.js'

export const studyTracks = ['civil-service', 'english', 'general'] as const
export type StudyTrack = (typeof studyTracks)[number]

export const studyActions = [
  'exercise',
  'mock-exam',
  'mock-grade',
  'dialogue',
  'attempt',
  'dialogue-reply',
  'hint',
  'explain',
  'review',
] as const
export type StudyAction = (typeof studyActions)[number]
export type StudyShortcut = Exclude<StudyAction, 'attempt' | 'dialogue-reply' | 'mock-grade'>
export type StudyCommand =
  | { track: StudyTrack; action: StudyShortcut; text: string }
  | { track: StudyTrack; action: 'exercise'; text?: undefined }
export type StudyPhase = 'start' | 'guided' | 'question' | 'dialogue' | 'mock' | 'feedback'

type StudyProfile = {
  label: TranslationKey
  exercises: [TranslationKey, TranslationKey, ('exercise' | 'dialogue' | 'mock-exam')?][]
  instruction: string
}

export const studyProfiles: Record<StudyTrack, StudyProfile> = {
  'civil-service': {
    label: 'studyCivilService',
    exercises: [
      ['studyReasoning', 'studyReasoningPrompt'],
      ['studyData', 'studyDataPrompt'],
      ['examVerbal', 'examVerbalPrompt'],
      ['examQuant', 'examQuantPrompt'],
      ['studySummary', 'studySummaryPrompt'],
      ['examMeasures', 'examMeasuresPrompt'],
      ['examMemo', 'examMemoPrompt'],
      ['studyInterview', 'studyInterviewPrompt', 'dialogue'],
      ['studyMockExam', 'studyMockPrompt', 'mock-exam'],
    ],
    instruction: [
      '辅导中国公务员考试。优先沿用给定题干、选项、材料及题库参考答案，保留题库来源。自行命题时标明模拟题，给全材料和作答要求。招考规则以对应年度主管部门公告为准。',
      '行测专项自拟练习每次给一道题及完整选项或数据，作答后讲解推理、速算或干扰项。若学习者明确要求模拟卷，给整份试卷，第一行单独写「【模拟卷】卷名」，然后给题目、分值和作答要求。只在实际交卷并完成批改时单独写一行「【模考成绩】实得分/满分」，用数字替换分数。这两个标记使用中文。',
      ...Object.values(civilGuides),
    ].join('\n'),
  },
  english: {
    label: 'studyEnglish',
    exercises: [
      ['studyVocabulary', 'studyVocabularyPrompt'],
      ['studyReading', 'studyReadingPrompt'],
      ['studyConversation', 'studyConversationPrompt', 'dialogue'],
      ['studyWriting', 'studyWritingPrompt'],
    ],
    instruction:
      '辅导英语。用英文给例句、短文和对话，讲解沿用学习者发起练习时的语言或其指定的语言。词汇结合语境和搭配，阅读要求用原文支持判断。情景对话每次只扮演对方说一轮，等待回应。批改表达时引用学习者的原句，挑一到两个最影响理解的语法、用词或语气问题，给自然改写和理由，再邀请学习者重说或重写。',
  },
  general: {
    label: 'studyGeneral',
    exercises: [],
    instruction:
      '根据学习者的科目和目标教学。概念用小例子解释，再请学习者用自己的话说明。检验掌握程度时给一道能迁移到新情境的问题。',
  },
}

/** 只根据当前分支上已完成的教学动作推进练习。提示不会结束本题。 */
export function studyPhase(messages: readonly Message[], track: StudyTrack): StudyPhase {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const reply = messages[index]
    if (reply.role !== 'assistant') {
      continue
    }
    if (reply.studyTrack !== track) {
      return 'start'
    }
    if (
      reply.status !== 'done' ||
      reply.blocks.some((block) => block.type === 'text' && block.isTemplate) ||
      (reply.stopReason !== undefined && reply.stopReason !== 'end_turn') ||
      !reply.blocks.some((block) => block.type === 'text' && !block.isTemplate && block.text.trim())
    ) {
      continue
    }
    if (track === 'civil-service') {
      if (reply.studyAction === 'mock-grade') {
        return mockScore(studyReplyText(reply)) ? 'feedback' : 'mock'
      }
      if (reply.studyAction === 'mock-exam' || mockTitle(studyReplyText(reply), reply.studyAction)) {
        return 'mock'
      }
    }
    switch (reply.studyAction) {
      case 'exercise':
        return 'question'
      case 'dialogue':
      case 'dialogue-reply':
        return 'dialogue'
      case 'attempt':
      case 'explain':
      case 'review':
        return 'feedback'
      case 'hint':
        break
      default:
        return 'guided'
    }
  }
  return 'start'
}

export function typedStudyAction(
  messages: readonly Message[],
  track: StudyTrack | undefined
): StudyAction | undefined {
  const phase = track ? studyPhase(messages, track) : 'start'
  if (phase === 'question') {
    return 'attempt'
  }
  if (phase === 'dialogue') {
    return 'dialogue-reply'
  }
  if (phase === 'mock') {
    return 'mock-grade'
  }
  return undefined
}

const studySteps: Record<StudyAction, string> = {
  'mock-exam':
    '生成一份五题的原创行测模拟卷，涵盖判断推理、数量关系、言语理解和资料分析。第一行单独写【模拟卷】和具体卷名。每题只有一个正确选项，每题20分，总分100分。给齐题干、材料和四个选项，留待交卷后公布答案。',
  'mock-grade':
    '沿用这份卷的题目和分值。遇到提问或部分作答时按需提示并等候交卷。收到全部答案或明确交卷后，逐题核对选项、解释正确答案并给分，未答题计零分。核对各题得分合计后，单独一行原样使用中文标记【模考成绩】再写数字形式的实得分/满分，例如【模考成绩】60/100。只在已批改时输出这一行。',
  exercise:
    '本轮只出一道可独立作答的题。把必要材料、题干和答题要求给齐，避免在例子或选项旁暗示答案。根据最近一次作答调整难度；同类练习要换材料或情境。等待作答。',
  dialogue:
    '本轮开始模拟。交代角色和场景，再给考生一道题或说一句角色台词，然后等学习者回应。保留范例和点评给后续回合。',
  attempt:
    '若学习者提交了作答，先明确哪些地方对、哪些地方要改，引用其答案里的具体词句或步骤，讲清一处关键原因。核对题目条件和计算，给一个简短的订正建议或参考答案。到此结束，省去对错误结果的额外猜测。若学习者是在提问或请求提示，按其请求回应；请求提示时保留答案。',
  'dialogue-reply':
    '若学习者正在扮演角色或答题，针对这次回答给一条具体反馈，再追问一个问题或接一句角色台词，等待回应。学习者要求结束、讲解或纠正时，按其请求回应。',
  hint: '只给当前题的一条可执行线索，然后等待作答。保留正确选项、最终结论、关键计算结果和完整答案。',
  explain:
    '讲解当前题的参考答案和关键依据；如果学习者作答了，先定位其思路在哪一步成立或偏离。最后点出一个下次可用的方法。',
  review:
    '根据会话中具体的作答与反馈，简短写出已掌握的要点、还要复练的地方和一道自测方向。没有尝试过的内容不做掌握判断。',
}

export function studyInstructions(
  track: StudyTrack | undefined,
  action?: StudyAction,
  text = '',
  history: readonly Message[] = []
): string {
  if (!track) {
    return ''
  }
  return [
    '你是本次对话的学习教练。优先使用学习者提供的题目和材料，直接进入当前环节。每次只推进一步，使用学习者指定的语言和难度。沿用刚才的题目和条件，避免猜测学习者的程度或成绩。',
    studyProfiles[track].instruction,
    track === 'civil-service' ? civilMethod(action, text, history) : '',
    action
      ? studySteps[action]
      : '从学习者这次的具体目标开始。若问题足够明确，先给一个小例子或引导一步，再留一个可回答的问题；如果明确要求直接讲解，直接说明。若缺少必要信息，只问一个聚焦的问题。',
  ]
    .filter(Boolean)
    .join('\n')
}
