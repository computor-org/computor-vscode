import { expect } from 'chai';

import { assignmentBadge } from '../../src/utils/contentIconSvg';

/**
 * The badge on an assignment square describes the last tested version: did its
 * tests pass, and was *that version* submitted (computor-org/issues#404).
 *
 * It used to pair the last test result with "was anything ever submitted", so
 * a failed submission followed by a passing test run drew the green double
 * check that means "done", although the passing version was never submitted.
 */
describe('assignment badge', () => {
  const tested = (score: number, submit: boolean | null | undefined, submitted: boolean) => ({
    submitted,
    result: { result: score, submit },
  });

  it('shows one check when the passing version was not submitted, even after an earlier submission', () => {
    expect(assignmentBadge(tested(1, false, true))).to.equal('success');
  });

  it('shows the double check only when the passing version itself was submitted', () => {
    expect(assignmentBadge(tested(1, true, true))).to.equal('success-submitted');
  });

  it('shows a cross only when the failing version itself was submitted', () => {
    expect(assignmentBadge(tested(0.5, true, true))).to.equal('failure-submitted');
  });

  it('shows the not-submitted failure when a failing test follows a submission of another version', () => {
    expect(assignmentBadge(tested(0.5, false, true))).to.equal('failure');
  });

  it('keeps the plain test badges before anything was submitted', () => {
    expect(assignmentBadge(tested(1, false, false))).to.equal('success');
    expect(assignmentBadge(tested(0, false, false))).to.equal('failure');
  });

  it('falls back to the assignment-wide flag when the result does not say', () => {
    expect(assignmentBadge(tested(1, undefined, true))).to.equal('success-submitted');
    expect(assignmentBadge(tested(1, null, false))).to.equal('success');
  });

  it('marks a submission whose test has not finished yet', () => {
    expect(assignmentBadge({ submitted: true, result: null })).to.equal('submitted');
  });

  it('carries no badge when nothing was tested or submitted', () => {
    expect(assignmentBadge({ submitted: false, result: null })).to.equal('none');
    expect(assignmentBadge(undefined)).to.equal('none');
  });
});
