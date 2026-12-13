import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  extractPdfPagesText, generateBookFlashcards, useBookLibraryStore,
  type BookFlashcard, type BookFlashcardRating
} from '../../services/books/index.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconTrashOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { ensureModelConnection } from '../settings/settingsDialogState.js'
import { BookIcon } from './BookIcon.js'
import type { StudyPaneProps } from './BookStudyStageView.js'
import styles from './BookStudy.module.css'

type Props = StudyPaneProps & {
  visible: boolean
  due: BookFlashcard[]
  startPage: number
  endPage: number
  chapterTitle: string
  nvidiaOcrKey?: string
}

const levels = { new: 'bookCardNew', learning: 'bookLearning', mastered: 'bookMastered' } as const
const ratings = { again: 'bookAgain', good: 'bookGood', easy: 'bookMastered' } as const

function Flashcard({ card, jump, browse, onReviewed }: {
  card: BookFlashcard
  jump: Props['jump']
  browse: boolean
  onReviewed: () => void
}) {
  const t = useTranslate()
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const update = async (action: BookFlashcardRating | 'delete') => {
    if (busy) {return}
    setBusy(true)
    try {
      const library = useBookLibraryStore.getState()
      if (action === 'delete') {
        await library.removeFlashcard(card.bookId, card.id)
      } else {
        await library.reviewFlashcard(card.bookId, card.id, action)
        setRevealed(false)
        onReviewed()
      }
    } catch {
      showToast({ key: 'bookWriteError', type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return <article className={styles.studyCard}>
    <div className={styles.noteHead}>
      <span className={styles.badge} data-tone={card.mastery}>{t(levels[card.mastery])}</span>
      <button type="button" onClick={() => jump(card.page)}>p.{card.page}</button>
      {browse && <IconButton icon={<IconTrashOutline16 />} tooltip={t('bookDeleteCard')}
        disabled={busy} onClick={() => void update('delete')} />}
    </div>
    <strong className={styles.front}>{card.front}</strong>
    {browse || revealed ? <>
      <div className={styles.back}>
        <Markdown content={card.back} cacheKey={card.id} loading={false} disableLink={false} />
      </div>
      {!browse && <div className={styles.ratings}>
        {(Object.keys(ratings) as BookFlashcardRating[]).map(rating =>
          <button type="button" key={rating} disabled={busy} data-tone={rating} onClick={() => void update(rating)}>
            {t(ratings[rating])}
          </button>)}
      </div>}
    </> : <Button size="m" variant="outlined" block onClick={() => setRevealed(true)}>{t('bookShowAnswer')}</Button>}
  </article>
}

export function BookFlashcardsPane({ visible, book, pdf, jump, due, startPage, endPage, chapterTitle, nvidiaOcrKey }: Props) {
  const t = useTranslate()
  const [browse, setBrowse] = useState(false)
  const [allIndex, setAllIndex] = useState<number>()
  const [generating, setGenerating] = useState(false)
  const active = useRef<AbortController>()
  useEffect(() => () => active.current?.abort(), [pdf, startPage, endPage])

  const generate = async () => {
    if (active.current || !ensureModelConnection()) {return}
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setGenerating(true)
    try {
      const source = await extractPdfPagesText(pdf, startPage, endPage, { signal, nvidiaOcrKey })
      signal.throwIfAborted()
      if (!source.text.trim()) {throw new Error(t('bookNoText'))}
      const generated = await generateBookFlashcards({
        bookTitle: book.title, author: book.author, chapterTitle,
        excerpt: source.text, pageRange: source.pageRange, signal
      })
      signal.throwIfAborted()
      const added = await useBookLibraryStore.getState().addFlashcards(book.id, generated.map(card => ({ ...card, chapterTitle })))
      setAllIndex(undefined)
      setBrowse(false)
      showToast({ key: 'bookCardsAdded', params: { count: added.length } })
    } catch (error) {
      if (!signal.aborted) {
        showToast({ key: 'bookGenerateFailed', params: { reason: error instanceof Error ? error.message : t('replyInterrupted') }, type: 'error' })
      }
    } finally {
      active.current = undefined
      setGenerating(false)
    }
  }

  const cards = book.flashcards ?? []
  const current = allIndex === undefined ? due[0] : cards[allIndex]
  const mastered = cards.filter(card => card.mastery === 'mastered').length
  const reviewed = () => {
    if (allIndex !== undefined) {
      setAllIndex(allIndex + 1 < cards.length ? allIndex + 1 : undefined)
    }
  }

  return <div hidden={!visible} className={styles.feed}>
    <div className={styles.metrics}>
      <div><b>{cards.length}</b>{t('bookCardTotal')}</div>
      <div><b>{due.length}</b>{t('bookDue')}</div>
      <div><b>{mastered}</b>{t('bookMastered')}</div>
    </div>
    {generating ? <Button size="m" variant="outlined" block onClick={() => active.current?.abort()}>
      <span className={styles.spinner} />{t('bookCancelGeneration')}
    </Button> : <Button block size="m" onClick={() => void generate()}>
      <BookIcon name="spark" />{t('bookGenerateCards')}
    </Button>}
    <div className={styles.segment} data-pair>
      <button type="button" aria-pressed={!browse} onClick={() => setBrowse(false)}>{t('bookReview')}</button>
      <button type="button" aria-pressed={browse} onClick={() => { setBrowse(true); setAllIndex(undefined) }}>{t('bookBrowseCards')}</button>
    </div>
    {!cards.length ? <div className={styles.empty}><BookIcon name="cards" size={32} />{t('bookNoCards')}</div> :
      browse ? cards.map(card => <Flashcard key={card.id} card={card} jump={jump} browse onReviewed={reviewed} />) :
        <>
          <div className={styles.noteHead}>
            <span className={styles.hint}>{allIndex === undefined ? t('bookDueCount', { count: due.length }) :
              (allIndex + 1) + ' / ' + cards.length}</span>
            <button type="button" onClick={() => setAllIndex(allIndex === undefined ? 0 : undefined)}>
              {t(allIndex === undefined ? 'bookReviewAll' : 'bookReviewDue')}
            </button>
          </div>
          {current ? <Flashcard key={current.id} card={current} jump={jump} browse={false} onReviewed={reviewed} /> :
            <div className={styles.empty}><BookIcon name="cards" size={32} />{t('bookCaughtUp')}</div>}
        </>}
  </div>
}
