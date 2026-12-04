import { describe, expect, it } from 'vitest'
import { answersFor } from '../../../resources/term-bridge/hooks/register'

const color = { question: 'Color?', options: [{ label: 'Red' }, { label: 'Blue' }] }
const size = { question: 'Size?', options: [{ label: 'S' }, { label: 'L' }] }
const name = { question: 'Name?' }

describe('answersFor', () => {
  it('gives one question the whole reply, lines and all', () => {
    expect(answersFor([color], 'Purple\nwith dots')).toEqual({ 'Color?': 'Purple\nwith dots' })
  })

  it('sends a single option to the question that offers it', () => {
    expect(answersFor([color, size], 'L')).toEqual({ 'Size?': 'L' })
  })

  it('gives each question its own line', () => {
    expect(answersFor([color, size, name], 'Blue\nS\nRob')).toEqual({
      'Color?': 'Blue',
      'Size?': 'S',
      'Name?': 'Rob'
    })
  })

  it('matches options regardless of line order, and fills the rest in order', () => {
    expect(answersFor([color, size, name], 'L\n Rob \n\nRed')).toEqual({
      'Color?': 'Red',
      'Size?': 'L',
      'Name?': 'Rob'
    })
  })

  it('keeps extra lines with the last open question', () => {
    expect(answersFor([color, name], 'Red\nRob\nand Ann')).toEqual({
      'Color?': 'Red',
      'Name?': 'Rob\nand Ann'
    })
  })

  it('leaves a question without a line unanswered', () => {
    expect(answersFor([color, size, name], 'Blue\nRob')).toEqual({
      'Color?': 'Blue',
      'Size?': 'Rob'
    })
  })

  it('answers nothing when there is no question', () => {
    expect(answersFor([], 'Blue')).toEqual({})
  })
})
