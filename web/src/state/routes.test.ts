import { describe, expect, it } from 'vitest'

import { isWorkspaceRoute, workspaceRoutes } from './routes'

// The shell treats a pathname as a workspace route exactly when the router
// would mount one, so the table pins react-router's own tolerance: trailing
// slashes and case fold into a match, near misses never do.
describe('isWorkspaceRoute', () => {
  it.each([
    ['root', '/'],
    ['focused', '/focused'],
    ['tile', '/tile'],
    ['root double slash', '//'],
    ['focused trailing slash', '/focused/'],
    ['tile trailing slashes', '/tile//'],
    ['focused uppercase', '/FOCUSED'],
    ['tile uppercase slash', '/Tile/'],
  ])('accepts what the router accepts (%s)', (_name, pathname) => {
    expect(isWorkspaceRoute(pathname)).toBe(true)
  })

  it.each([
    ['prefix spill', '/tilex'],
    ['nested path', '/focused/deep'],
    ['sessions', '/sessions'],
    ['session view', '/s/01ABC0000000000'],
    ['jobs', '/jobs'],
  ])('rejects near misses (%s)', (_name, pathname) => {
    expect(isWorkspaceRoute(pathname)).toBe(false)
  })

  it('matches every registered path', () => {
    expect(workspaceRoutes.length).toBeGreaterThan(0)
    for (const { path } of workspaceRoutes) {
      expect(isWorkspaceRoute(path)).toBe(true)
    }
  })
})
