import { expect, test, type Page } from '@playwright/test'

// One turn through the UI end to end: the harness (scripts/e2e.sh) builds
// ajent and swarm, starts the fake provider and the service, and hands the
// coordinates over through environment variables.
//
//   SWARM_URL       service base URL
//   SWARM_USER      unix username the service runs as
//   SWARM_PASSWORD  seeded login password
//   SWARM_WORKSPACE directory to launch the session in

const url = process.env.SWARM_URL ?? 'http://127.0.0.1:8382'
const user = process.env.SWARM_USER ?? 'runner'
const password = process.env.SWARM_PASSWORD ?? 'smoke-secret'
const workspace = process.env.SWARM_WORKSPACE ?? '/tmp/smoke-ws'

test.describe.configure({ mode: 'serial' })

// signIn brings one fresh page past the login gate into the sessions grid.
async function signIn(page: Page) {
  await page.goto(url)
  await page.getByLabel('Username').fill(user)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('link', { name: 'Sessions' }).click()
  await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible()
}

test('login reaches the sessions screen', async ({ page }) => {
  await signIn(page)
})

test('launch a session and drive one turn', async ({ page }) => {
  await signIn(page)

  await page.getByRole('button', { name: 'Launch session' }).click()
  await page.getByLabel('Directory path').fill(workspace)
  await page.getByRole('button', { name: 'Launch' }).click()

  // the view navigates to /s/<id> once the child serves
  await expect(page).toHaveURL(/\/s\//, { timeout: 30_000 })
  const sessionId = page.url().split('/s/')[1]!
  expect(sessionId).not.toBe('')

  // the fleet attaches and the composer goes live; anchor on role so the
  // Queue button's aria-label cannot collide with substring matching
  const prompt = page.getByRole('textbox', { name: 'Prompt' })
  await expect(prompt).toBeEnabled({ timeout: 30_000 })

  await prompt.fill('Say the smoke test phrase.')
  await prompt.press('Enter')

  // the provider's streamed reply commits and renders; scoped to the transcript
  // because the auto-titler echoes the same sentence into the page title and the
  // rail row (the fake provider answers every prompt alike), exact keeps the
  // turn-end status line, which quotes the same reply, out of the match
  const reply = page
    .getByRole('region', { name: 'Transcript' })
    .getByText('The smoke test reply.', { exact: true })
  await expect(reply).toBeVisible({ timeout: 30_000 })
})

test('the session card reports online with the reply visible after reload', async ({ page }) => {
  await signIn(page)

  const card = page.locator('.grid .card').first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByText('online')).toBeVisible()
  await expect(card.getByText('swarm', { exact: true })).toBeVisible()

  // the committed history survives a fresh subscription; scoped to the transcript
  // and exact because the auto-titler lands the same sentence as the page title
  // (the fake provider answers every prompt alike) and the turn-end status line
  // quotes the reply. Latest, not only: this session collects turns from other
  // tests, and any committed reply proves the history reloaded
  await card.getByRole('link', { name: 'Open' }).click()
  const reply = page
    .getByRole('region', { name: 'Transcript' })
    .getByText('The smoke test reply.', {
      exact: true,
    })
  await expect(reply.last()).toBeVisible({ timeout: 30_000 })
})

test('the job editor keeps its action footer visible while the form scrolls', async ({ page }) => {
  // jsdom cannot lay out the sticky split, so this pins the real thing at
  // both the desktop card and its inner scroll body
  await signIn(page)
  await page.goto(`${url}/jobs/new`)

  const modal = page.locator('.modal.job-editor')
  const scroll = modal.locator('.editor-scroll')
  const actions = modal.locator('.editor-actions')
  await expect(scroll).toBeVisible()

  // the card never scrolls itself; the body owns overflow
  await expect(modal).toHaveCSS('overflow-y', 'hidden')
  await expect(scroll).toHaveCSS('overflow-y', 'auto')

  // a short viewport guarantees the capped card overflows, then the footer
  // still sits fully inside it instead of scrolling away with the fields
  await page.setViewportSize({ width: 900, height: 480 })
  expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  const box = await actions.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.y + box!.height).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight))

  // and the save action still works from that always-visible footer; the name
  // is unique per run so a repeat never trips the job-name conflict
  const jobName = `e2e-sticky-${Date.now()}`
  await page.getByRole('textbox', { name: /^Name/ }).fill(jobName)
  await page.getByLabel(/Workspace directory/).fill(workspace)
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page.getByText(`Job “${jobName}” saved.`)).toBeVisible({ timeout: 15_000 })
})

test('reduced motion leaves overlay entrances at zero duration', async ({ page }) => {
  // Playwright emulates the media feature before any stylesheet loads, so the
  // reduced-motion block is in force from the first paint
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signIn(page)

  const card = page.locator('.grid .card').first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByRole('button', { name: /^Rename/ }).click()

  // the shared modal shell: backdrop and card both carry enter keyframes, and
  // under the preference they resolve to zero duration instead of animating
  const backdrop = page.locator('.modal-backdrop')
  await expect(backdrop).toBeVisible()
  await expect(backdrop).toHaveCSS('animation-name', 'fade-in')
  await expect(backdrop).toHaveCSS('animation-duration', '0s')
  const modal = page.locator('.modal-backdrop .modal')
  await expect(modal).toHaveCSS('animation-name', 'modal-card-in')
  await expect(modal).toHaveCSS('animation-duration', '0s')
})

test('the phone session fits its width through a waiting dialog', async ({ browser }) => {
  // jsdom lays nothing out, so the wrap and the room the dialog takes are
  // pinned on the real sheet at the 320px floor
  const phone = await browser.newContext({
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
  })
  const page = await phone.newPage()
  try {
    await page.goto(url)
    await page.getByLabel('Username').fill(user)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('region', { name: 'Live sessions' })).toBeVisible({
      timeout: 30_000,
    })

    // the session the earlier turn launched opens by tap, like every row
    await page.locator('[data-session-id]').first().click()
    await expect(page).toHaveURL(/\/s\//, { timeout: 30_000 })
    const prompt = page.getByRole('textbox', { name: 'Prompt' })
    await expect(prompt).toBeEnabled({ timeout: 30_000 })

    // nothing pans sideways: the scrolling host's content stays inside its
    // box, the page inside the viewport, and the status bar inside its own box
    const fitsWidth = () =>
      page.evaluate(() => {
        const content = document.querySelector('.mobile-content') as HTMLElement
        const bar = document.querySelector('.status-bar')
        return (
          content.scrollWidth <= content.clientWidth &&
          document.documentElement.scrollWidth <= window.innerWidth &&
          (bar === null || bar.scrollWidth <= bar.clientWidth)
        )
      })
    expect(await fitsWidth()).toBe(true)

    // the fake session reports a short bar, so seed a realistic one: more
    // chips than a 320px row holds must wrap onto a second line, never widen
    // the bar or the page. Seeding and measuring share one evaluate: a
    // stream-driven re-render between calls replaces the bar's children and
    // drops the seeded chips, so a bar caught mid-repaint returns null and
    // the poll retries.
    const seedBar = () =>
      page.evaluate(() => {
        const bar = document.querySelector('.status-bar')
        if (bar === null) return null
        const lead = bar.querySelector('.spinner')
        if (lead === null) return null
        const chips = [
          'context 120k',
          'agents 2 active · 5 total · 3 done',
          '3 queued',
          '14 turns',
          'auto+write',
        ].map((text) => {
          const chip = document.createElement('span')
          chip.className = 'badge'
          chip.textContent = text
          bar.appendChild(chip)
          return chip
        })
        const content = document.querySelector('.mobile-content') as HTMLElement
        // keep in step with fitsWidth above: the same checks, read while the
        // seeded chips are still in the bar
        const fits =
          content.scrollWidth <= content.clientWidth &&
          document.documentElement.scrollWidth <= window.innerWidth &&
          bar.scrollWidth <= bar.clientWidth
        const leadBottom = lead.getBoundingClientRect().bottom
        const wrappedBelow = [...bar.children].some(
          (el) => !el.classList.contains('sr-only') && el.getBoundingClientRect().top >= leadBottom,
        )
        for (const chip of chips) chip.remove()
        return { fits, wrappedBelow }
      })
    let seeded!: NonNullable<Awaited<ReturnType<typeof seedBar>>>
    await expect
      .poll(
        async () => {
          const measured = await seedBar()
          if (measured !== null) seeded = measured
          return measured
        },
        { timeout: 30_000 },
      )
      .not.toBeNull()
    expect(seeded.fits).toBe(true)
    expect(seeded.wrappedBelow).toBe(true)

    // one gated bash call parks the turn on a permission dialog (exact: the
    // dock's live region announces the same sentence)
    await prompt.fill('Run the smoke tool call.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('Allow `bash` tool call?', { exact: true })).toBeVisible({
      timeout: 30_000,
    })

    // the composer and the status bar gave their room to the cards
    await expect(page.locator('.composer-placeholder')).toHaveText('Answer the dialog above')
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toHaveCount(0)
    await expect(page.locator('.status-bar')).toHaveCount(0)
    expect(await fitsWidth()).toBe(true)

    // a denial settles it, the turn runs on to its reply, and both return
    // with the page still inside the viewport
    await page.getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('.status-bar .spinner.idle')).toBeVisible({ timeout: 30_000 })
    // the earlier turn's reply sits above, the new one lands last
    const reply = page.getByLabel('Transcript', { exact: true }).getByText('The smoke test reply.')
    await expect(reply.last()).toBeVisible()
    await expect(page.locator('.status-bar')).toBeVisible()
    await expect(page.locator('.composer-placeholder')).toHaveCount(0)
    expect(await fitsWidth()).toBe(true)
  } finally {
    await phone.close()
  }
})

test('rail rows drag to group and chains inherit the color', async ({ page }) => {
  await signIn(page)

  // two fresh launches ride the rail beside the earlier turn's session, so
  // three rows total. Each launch targets its own empty directory: sessions
  // run from one directory auto-group at launch, and a manual drag must stay
  // the thing under test here. Custom path is explicit because known
  // workspaces preselect once sessions exist, and that reveal races the
  // discovery poll on a slow runner
  for (const dir of [`${workspace}/drag-a`, `${workspace}/drag-b`]) {
    await page.getByRole('button', { name: 'Launch session' }).click()
    await page.getByLabel('Working directory').selectOption('')
    await page.getByLabel('Directory path').fill(dir)
    await page.getByRole('button', { name: 'Launch', exact: true }).click()
    await expect(page).toHaveURL(/\/s\//, { timeout: 30_000 })
    await page.getByRole('link', { name: 'Sessions' }).click()
  }

  await page.goto(`${url}/focused`)
  const rows = page.locator('.rail-row[data-session-id]')
  await expect(rows).toHaveCount(3, { timeout: 30_000 })

  // HTML5 drags need synthesized events; the last two rows are both Waiting,
  // so a drop groups them inside one section and the stack can form. The
  // dragstart runs in its own evaluate: its store update flushes before the
  // dispatch returns, so the drag is live before the hover and drop land, the
  // way real gestures spread over ticks; neither handler reads the transfer back
  await page.evaluate(() => {
    const railRows = [...document.querySelectorAll<HTMLElement>('.rail-row[data-session-id]')]
    const source = railRows[railRows.length - 1]!
    source.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        cancelable: true,
        dataTransfer: new DataTransfer(),
      }),
    )
  })
  await page.evaluate(() => {
    const railRows = [...document.querySelectorAll<HTMLElement>('.rail-row[data-session-id]')]
    const source = railRows[railRows.length - 1]!
    const target = railRows[railRows.length - 2]!
    const drag = (el: Element, type: string) =>
      el.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }),
      )
    drag(target, 'dragover')
    drag(target, 'drop')
    drag(source, 'dragend')
  })

  // both members show the dot and cluster into one connected stack
  await expect(page.locator('.rail-row .group-dot')).toHaveCount(2, { timeout: 30_000 })
  await expect(rows.last()).toHaveAttribute('data-group-pos', /first|last/)
  const positions = await rows.evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-group-pos')).filter(Boolean),
  )
  expect(positions).toEqual(expect.arrayContaining(['first', 'last']))

  // chain a fresh session behind the group: the menu entry launches a child,
  // and chain inheritance colors it with the group's hue end to end
  const grouped = page.locator('.rail-row[data-group-pos="first"]')
  await grouped.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Chain new session…' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByLabel('Session start prompt (required)').fill('Carry the group task forward.')
  await page.getByRole('button', { name: 'Chain new session' }).click()

  // every member row reads one shared color through its own dot
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const dots = [...document.querySelectorAll('.rail-row[data-session-id] .group-dot')]
          const hues = new Set(
            dots.map((d) =>
              d.closest<HTMLElement>('[data-session-id]')!.style.getPropertyValue('--group-color'),
            ),
          )
          return `${dots.length} dot(s), ${hues.size} hue(s)`
        }),
      { timeout: 30_000 },
    )
    .toBe('3 dot(s), 1 hue(s)')
})

test('two launches from one directory announce and undo their auto group', async ({ page }) => {
  await signIn(page)

  const dir = `${workspace}/auto-group`
  const launch = async () => {
    await page.getByRole('button', { name: 'Launch session' }).click()
    await page.getByLabel('Working directory').selectOption('')
    await page.getByLabel('Directory path').fill(dir)
    await page.getByRole('button', { name: 'Launch', exact: true }).click()
    await expect(page).toHaveURL(/\/s\//, { timeout: 30_000 })
    return page.url().split('/s/')[1]!
  }

  // the first launch has no mate, the second opens the group and announces it
  const first = await launch()
  await page.getByRole('link', { name: 'Sessions' }).click()
  const second = await launch()

  await expect(page.getByText(/Created a group with 2 sessions from/)).toBeVisible()
  // the row reads as a warm notice, never a neutral surface
  const edge = await page
    .locator('.launch-toasts .toast')
    .first()
    .evaluate((el) => getComputedStyle(el).borderLeftColor)
  const [red, , blue] = edge.match(/\d+/g)!.map(Number)
  expect(red).toBeGreaterThan(blue)
  // the launch stack hangs from the top, clear of the composer the way every
  // other toast stack is
  const launchToast = page.locator('.launch-toasts .toast').first()
  const composer = page.locator('.composer')
  await expect(composer).toBeVisible()
  const [toastBox, composerBox] = await Promise.all([
    launchToast.boundingBox(),
    composer.boundingBox(),
  ])
  expect(toastBox).not.toBeNull()
  expect(composerBox).not.toBeNull()
  const clear =
    toastBox!.y + toastBox!.height <= composerBox!.y ||
    composerBox!.y + composerBox!.height <= toastBox!.y ||
    toastBox!.x + toastBox!.width <= composerBox!.x ||
    composerBox!.x + composerBox!.width <= toastBox!.x
  expect(clear).toBe(true)
  // the stack is centered: the row's midpoint sits on the viewport's
  const viewport = page.viewportSize()!
  expect(Math.abs(toastBox!.x + toastBox!.width / 2 - viewport.width / 2)).toBeLessThan(8)

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText(/Created a group with 2 sessions from/)).toHaveCount(0)
  // reverting one grouping is not an opt-out: no pause confirmation follows
  await expect(page.getByText(/Auto-grouping is paused for/)).toHaveCount(0)

  // the undo dissolved the group, both rows read ungrouped again
  await page.goto(`${url}/focused`)
  for (const id of [first, second]) {
    const row = page.locator(`.rail-row[data-session-id="${id}"]`)
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(row.locator('.group-dot')).toHaveCount(0)
  }

  // the directory still groups: a third launch announces a fresh auto group
  await page.getByRole('link', { name: 'Sessions' }).click()
  await launch()
  await expect(page.getByText(/Created a group with 3 sessions from/)).toBeVisible()
  // undoing that one reverts it too, and leaves the later editor smoke its own
  // group to dissolve
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText(/Created a group with 3 sessions from/)).toHaveCount(0)
})

test("the dot's editor renames, recolors and dissolves a group", async ({ page }) => {
  await signIn(page)

  // one of the grouped rows from the previous test opens the shared editor
  await page.goto(`${url}/focused`)
  const rows = page.locator('.rail-row[data-session-id]')
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })
  await page.locator('.rail-row .group-dot').first().click()
  const dialog = page.getByRole('dialog', { name: 'Session group' })
  await expect(dialog).toBeVisible()

  // the rename commits on Enter; the recolor clicks through even though the
  // controlled swatch only reads checked once the listing refreshes back, the
  // row tint below is what proves the write landed
  const name = dialog.getByLabel('Name')
  await name.fill('The smoke group')
  await name.press('Enter')
  await dialog.getByRole('radio', { name: 'Color 5' }).click()

  // this device's rows settle first, so both writes have landed server-side
  await expect(page.locator('.rail-row[style*="--group-5"]')).not.toHaveCount(0, {
    timeout: 30_000,
  })
  await page.reload()
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.rail-row[data-session-id] .group-dot')).not.toHaveCount(0)
  const hue = await page.locator('.rail-row[data-session-id][style*="--group-5"]').count()
  expect(hue).toBeGreaterThan(0)
  await page.locator('.rail-row .group-dot').first().click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('Name')).toHaveValue('The smoke group')
  await expect(dialog.getByRole('radio', { name: 'Color 5' })).toBeChecked()

  // dissolution arms first, a single stray activation never destroys anything
  await dialog.getByRole('button', { name: 'Dissolve group' }).click()
  await expect(dialog.getByRole('button', { name: 'Dissolve?' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Dissolve?' }).click()

  // every member loses its dot and tint without a reload
  await expect(page.locator('.rail-row[data-session-id] .group-dot')).toHaveCount(0, {
    timeout: 30_000,
  })
})

test('a toast stacks clear of the composer', async ({ page }) => {
  // jsdom lays nothing out, so the top-anchored stack is pinned against the
  // real composer at the desktop viewport
  await signIn(page)

  const card = page.locator('.grid .card').first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  // the grid opens into the focused workspace with that session selected
  await card.getByRole('link', { name: 'Open' }).click()
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeEnabled({ timeout: 30_000 })

  // a rewind pick reports through the toast stack, whatever the fake provider
  // answers: the refusal path toasts too
  await page.getByRole('button', { name: 'Rewind', exact: true }).click()
  await page.locator('.rewind-row:not(.head)').first().click()

  const toast = page.locator('.toast').first()
  await expect(toast).toBeVisible()
  const composer = page.locator('.composer')
  await expect(composer).toBeVisible()

  const [toastBox, composerBox] = await Promise.all([toast.boundingBox(), composer.boundingBox()])
  expect(toastBox).not.toBeNull()
  expect(composerBox).not.toBeNull()
  // rows hang from the top of the viewport, so no stack height reaches the
  // composer, the Send button or the status bar
  const clear =
    toastBox!.y + toastBox!.height <= composerBox!.y ||
    composerBox!.y + composerBox!.height <= toastBox!.y ||
    toastBox!.x + toastBox!.width <= composerBox!.x ||
    composerBox!.x + composerBox!.width <= toastBox!.x
  expect(clear).toBe(true)
})

test('the history search holds its geometry over long prompts', async ({ page }) => {
  // the real layout bug this pins: a content-sized popover layer once read its
  // width from its own left placement, so a row wider than the viewport grew
  // the space it was given by the edge margin every frame and the overlay
  // flashed wider and wider. jsdom lays nothing out, so only the real page
  // can hold the box still.
  await signIn(page)

  const card = page.locator('.grid .card').first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByRole('link', { name: 'Open' }).click()
  const prompt = page.getByRole('textbox', { name: 'Prompt' })
  await expect(prompt).toBeEnabled({ timeout: 30_000 })

  // one committed prompt long enough that its unwrapped width clears the
  // viewport, which is what used to feed the width loop
  const reply = page.getByLabel('Transcript', { exact: true }).getByText('The smoke test reply.')
  const before = await reply.count()
  await prompt.fill(`needle ${'This is a long prompt for the history search overlay. '.repeat(60)}`)
  await prompt.press('Enter')
  await expect(reply).toHaveCount(before + 1, { timeout: 30_000 })

  await prompt.press('Control+r')
  const menu = page.locator('.search-menu')
  await expect(menu).toBeVisible()
  await prompt.pressSequentially('needle')
  await expect(menu.locator('.search-row mark').first()).toBeVisible()

  // one box across frames: no width, height or position churn
  const boxes = await menu.evaluate(async (el) => {
    const seen: string[] = []
    for (let i = 0; i < 20; i++) {
      const r = el.getBoundingClientRect()
      seen.push([r.left, r.top, r.width, r.height].map(Math.round).join(','))
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    return seen
  })
  expect(new Set(boxes).size).toBe(1)

  // a long prompt previews through a bounded window, never a wall of text
  const row = menu.locator('.search-row').first()
  expect((await row.textContent())!.length).toBeLessThan(200)
  expect(await row.textContent()).toContain('…')
})

test('a rail multi-selection groups and dissolves through the menu', async ({ page }) => {
  // jsdom synthesizes modifiers, so the real pointer gestures only prove out
  // here: ctrl-clicks build the selection, one right-click acts on all of it
  await signIn(page)

  // two fresh launches in their own directories, so nothing auto-groups and
  // the manual selection is the thing under test; each id is captured from
  // the launch navigation so the rows stay addressable however the rail sorts
  const ids: string[] = []
  for (const dir of [`${workspace}/select-a`, `${workspace}/select-b`]) {
    await page.getByRole('button', { name: 'Launch session' }).click()
    await page.getByLabel('Working directory').selectOption('')
    await page.getByLabel('Directory path').fill(dir)
    await page.getByRole('button', { name: 'Launch', exact: true }).click()
    await expect(page).toHaveURL(/\/s\//, { timeout: 30_000 })
    ids.push(page.url().split('/s/')[1]!)
    await page.getByRole('link', { name: 'Sessions' }).click()
  }

  await page.goto(`${url}/focused`)
  const rowOf = (id: string) => page.locator(`.rail-row[data-session-id="${id}"]`)
  await expect(rowOf(ids[0])).toBeVisible({ timeout: 30_000 })
  await expect(rowOf(ids[1])).toBeVisible()

  // ctrl-click toggles each row into the selection without opening either
  await rowOf(ids[0]).click({ modifiers: ['Control'] })
  await rowOf(ids[1]).click({ modifiers: ['Control'] })
  await expect(rowOf(ids[0])).toHaveAttribute('aria-pressed', 'true')
  await expect(rowOf(ids[1])).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('2 selected')).toBeVisible()
  // a ctrl-clicked row never opened anything, the main pane stays empty
  expect(page.locator('.workspace-main .session-header')).toHaveCount(0)

  // the menu over a picked row speaks for the whole selection
  await rowOf(ids[0]).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Group 2 sessions' }).click()
  await expect(rowOf(ids[0]).locator('.group-dot')).toHaveCount(1, { timeout: 30_000 })
  await expect(rowOf(ids[1]).locator('.group-dot')).toHaveCount(1)

  // dissolution rides the same selection and arms like every destructive verb
  await rowOf(ids[0]).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Dissolve 1 group' }).click()
  await page.getByRole('menuitem', { name: 'Dissolve?' }).click()
  await expect(rowOf(ids[0]).locator('.group-dot')).toHaveCount(0, { timeout: 30_000 })
  await expect(rowOf(ids[1]).locator('.group-dot')).toHaveCount(0)
})

test.describe('mobile touch floors', () => {
  // the fake provider answers `smoke tool call` with one gated bash call, so
  // a tool header renders behind the permission dialog this test opens
  test('shared controls meet the 44px touch floor on a phone', async ({ browser }, testInfo) => {
    // isMobile + hasTouch put the phone in the coarse-pointer layout the
    // 44px floors are written for; a bare viewport would measure the
    // desktop rules instead
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    const page = await phone.newPage()
    try {
      await page.goto(url)
      await page.getByLabel('Username').fill(user)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('region', { name: 'Live sessions' })).toBeVisible({
        timeout: 30_000,
      })

      // the session the earlier turn launched opens by tap
      await page.locator('[data-session-id]').first().click()
      await expect(page).toHaveURL(/\/s\//, { timeout: 30_000 })
      const prompt = page.getByRole('textbox', { name: 'Prompt' })
      await expect(prompt).toBeEnabled({ timeout: 30_000 })

      // one gated tool call parks the turn on the permission dialog, its
      // tool header rendering in the live transcript behind it. Touch
      // inverts Enter to a newline, so submission is the Send button's tap
      await prompt.fill('smoke tool call')
      await page.getByRole('button', { name: 'Send' }).click()
      await expect(page.getByText('Allow `bash` tool call?', { exact: true })).toBeVisible({
        timeout: 30_000,
      })

      // the mode chip sits in the session header, dialog or not, and its
      // menu carries the buttons the floor protects. /mode/i would also
      // match the model chip beside it
      await page.locator('.mode-chip').click()
      await expect(page.locator('.menu button').first()).toBeVisible()

      // jsdom lays nothing out, so the real browser's computed styles are
      // the truth the string tests pin. An absent element is noted and
      // skipped, its floor rides those tests.
      const floor = (selector: string) =>
        page.evaluate((sel) => {
          const el = document.querySelector(sel)
          if (el === null) return null
          return Number.parseFloat(getComputedStyle(el).minHeight)
        }, selector)
      for (const selector of ['.tool-header', '.menu button']) {
        const value = await floor(selector)
        if (value === null) {
          testInfo.annotations.push({ type: 'skip-note', description: `${selector} absent` })
          continue
        }
        expect(value).toBeGreaterThanOrEqual(44)
      }

      // the dialog was only staged for the floor measurements: deny it and
      // wait the turn out, so the session never stays parked on an open
      // dialog that a later test tapping this row would find instead of a
      // composer
      await page.getByRole('button', { name: 'Deny', exact: true }).click()
      await expect(prompt).toBeEnabled({ timeout: 30_000 })
    } finally {
      await phone.close()
    }
  })

  test('a refused action wraps under the switcher row on a phone', async ({ browser }) => {
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    const page = await phone.newPage()
    try {
      await page.goto(url)
      await page.getByLabel('Username').fill(user)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('region', { name: 'Live sessions' })).toBeVisible({
        timeout: 30_000,
      })
      await page.waitForSelector('.switch-row .switch-trailing', { timeout: 30_000 })

      // jsdom cannot lay out and the harness produces no real refusal, so seed
      // one: the wrapper keeps its behaviour role while the span joins the
      // row's own flex lines. Seeding and measuring share one evaluate: a
      // stream-driven re-render between calls replaces the row's children and
      // drops the injected span, so a row caught mid-repaint returns null and
      // the poll retries.
      const measure = () =>
        page.evaluate(() => {
          const row = document.querySelector('.switch-row')
          if (row === null) return null
          const trailing = row.querySelector('.switch-trailing')
          if (trailing === null) return null
          const buttons = row.querySelectorAll('.switch-trailing > button')
          const last = buttons.item(buttons.length - 1)
          if (last === null) return null
          const refusal = document.createElement('span')
          refusal.className = 'error-text'
          refusal.textContent =
            'resume refused: the recorded workspace has moved and the session cannot restart from it'
          trailing.appendChild(refusal)
          const box = refusal.getBoundingClientRect()
          const layout = {
            top: box.top,
            buttonsBottom: last.getBoundingClientRect().bottom,
            width: box.width,
            rowWidth: row.getBoundingClientRect().width,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }
          refusal.remove()
          return layout
        })
      let layout!: NonNullable<Awaited<ReturnType<typeof measure>>>
      await expect
        .poll(
          async () => {
            const measured = await measure()
            if (measured !== null) layout = measured
            return measured
          },
          { timeout: 30_000 },
        )
        .not.toBeNull()
      expect(layout.top).toBeGreaterThanOrEqual(layout.buttonsBottom)
      expect(layout.width).toBeGreaterThanOrEqual(layout.rowWidth * 0.9)
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth)
    } finally {
      await phone.close()
    }
  })
})
