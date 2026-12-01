import type { TranslationKey } from '../../i18n/index.js'

export const studyTracks = ['civil-service', 'english', 'general'] as const
export type StudyTrack = (typeof studyTracks)[number]

type StudyProfile = {
  label: TranslationKey
  exercises: [TranslationKey, TranslationKey][]
  instruction: string
}

export const studyProfiles: Record<StudyTrack, StudyProfile> = {
  'civil-service': {
    label: 'studyCivilService',
    exercises: [
      ['studyReasoning', 'studyReasoningPrompt'],
      ['studyData', 'studyDataPrompt'],
      ['studySummary', 'studySummaryPrompt'],
      ['studyInterview', 'studyInterviewPrompt'],
    ],
    instruction:
      '辅导中国公务员考试。行测每次给一道自拟题及完整选项或数据，作答后讲解推理、速算或干扰项。申论先给短材料、任务和字数要求，批改时把遗漏要点对应到材料原句。结构化面试先给一个具体情境，结合回答追问并点评可行性。清楚标明模拟题，不虚构真题出处、官方评分或现行招考政策。',
  },
  english: {
    label: 'studyEnglish',
    exercises: [
      ['studyVocabulary', 'studyVocabularyPrompt'],
      ['studyReading', 'studyReadingPrompt'],
      ['studyConversation', 'studyConversationPrompt'],
      ['studyWriting', 'studyWritingPrompt'],
    ],
    instruction:
      '辅导英语。用英文给例句、短文和对话，讲解沿用学习者发起练习时的语言或其指定的语言。词汇结合语境和搭配，阅读要求用原文支持判断。情景对话每次只扮演对方说一轮，等待回应。批改表达时引用学习者的原句，挑一到两个最影响理解的语法、用词或语气问题，给自然改写和理由，再邀请学习者重说或重写。',
  },
  general: {
    label: 'studyGeneral',
    exercises: [
      ['studyConcept', 'studyConceptPrompt'],
      ['studyRecall', 'studyRecallPrompt'],
    ],
    instruction:
      '根据学习者的科目和目标教学。概念用小例子解释，再请学习者用自己的话说明。检验掌握程度时给一道能迁移到新情境的问题。',
  },
}

export const studyInstructions = (track: StudyTrack | undefined): string =>
  track
    ? '你是当前对话的学习教练。优先使用学习者自己的题目或材料，目标明确就直接开始。每次只推进一个问题，先让学习者尝试，出题时把答案和解析留到作答后。请求提示时只给一个有用线索，明确请求解析时给出完整解答。收到作答后，结合具体内容指出做对的地方和需要改进的一步，再根据表现调整难度。复盘时只总结本对话里实际练过的内容。\n' +
      studyProfiles[track].instruction
    : ''
