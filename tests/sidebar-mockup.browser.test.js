import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {startPreview} from '../mockups/sidebar-navigation/preview.mjs';

test('sidebar comparison keeps browsing, opened content, breadcrumbs and scroll positions coordinated',async t=>{
  const server=await startPreview(0);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({headless:true,channel:process.env.SIDEBAR_MOCKUP_BROWSER_CHANNEL});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.locator('.content-card.selected').waitFor();
  const reset=()=>page.getByRole('button',{name:'Reset demo',exact:true}).click();
  const title=()=>page.locator('#main-content h1').textContent();
  const scroll=type=>page.locator('#list-'+type).evaluate(list=>list.scrollTop);
  const setScroll=(type,top)=>page.locator('#list-'+type).evaluate((list,top)=>{list.scrollTop=top;},top);
  const layout=name=>page.getByRole('button',{name,exact:true}).click();

  await t.test('tabs preserve their positions without changing the open lesson or its breadcrumb',async()=>{
    assert.equal(await title(),'Introducing yourself');
    await setScroll('lessons',360);const lessonScroll=await scroll('lessons');
    await page.getByRole('tab',{name:/Assignments/}).click();
    assert.equal(await title(),'Introducing yourself');
    assert.equal(await page.getByLabel('Lesson',{exact:true}).inputValue(),'introducing-yourself');
    await setScroll('assignments',440);const assignmentScroll=await scroll('assignments');
    await page.getByRole('tab',{name:/Lessons/}).click();
    assert.equal(await scroll('lessons'),lessonScroll);
    await page.getByRole('tab',{name:/Assignments/}).click();
    assert.equal(await scroll('assignments'),assignmentScroll);
    await page.locator('[data-submission-id="personal-introduction-0"]').click();
    assert.equal(await title(),'Maya Chen');
    assert.equal(await page.getByLabel('Assignment',{exact:true}).inputValue(),'personal-introduction');
    assert.equal(await page.locator('.content-card.selected').getAttribute('data-submission-id'),'personal-introduction-0');
  });

  await t.test('breadcrumb navigation reveals the appropriate list and handles units without content',async()=>{
    await reset();
    await page.getByRole('tab',{name:/Assignments/}).click();
    await page.getByLabel('Lesson',{exact:true}).selectOption('conversation');
    assert.equal(await page.getByRole('tab',{name:/Lessons/}).getAttribute('aria-selected'),'true');
    const visible=await page.locator('.content-card.selected').evaluate(card=>{
      const tile=card.getBoundingClientRect(),list=card.closest('.content-list').getBoundingClientRect();
      return tile.top>=list.top && tile.bottom<=list.bottom;
    });
    assert.ok(visible,'breadcrumb-selected lesson is visible inside its list');
    await page.getByLabel('Unit',{exact:true}).selectOption('extra-practice');
    assert.equal(await title(),'The manual alphabet');
    await page.getByLabel('Class',{exact:true}).selectOption('asl201');
    assert.equal(await title(),'Setting up your signing space');
    await page.getByLabel('Unit',{exact:true}).selectOption('portfolio');
    assert.equal(await title(),'No lessons here yet.');
    assert.equal(await page.locator('#item-choice-label').isVisible(),false);
    await page.getByLabel('Unit',{exact:true}).selectOption('upcoming');
    assert.equal(await title(),'No lessons here yet.');
    await page.getByRole('tab',{name:/Assignments/}).click();
    assert.equal(await title(),'No lessons here yet.','browsing does not replace an empty open context');
    await page.locator('[data-submission-id="portfolio-one-0"]').click();
    assert.equal(await page.getByLabel('Unit',{exact:true}).inputValue(),'portfolio');
    assert.equal(await page.getByLabel('Assignment',{exact:true}).inputValue(),'portfolio-one');
    await page.getByLabel('Class',{exact:true}).selectOption('asl101');
    await page.getByLabel('Unit',{exact:true}).selectOption('extra-practice');
    assert.equal(await title(),'No assignments here yet.');
  });

  await t.test('stacked panes scroll independently and restore each layout separately',async()=>{
    await reset();
    await setScroll('lessons',300);
    await page.getByRole('tab',{name:/Assignments/}).click();await setScroll('assignments',220);
    await layout('Stacked panes');
    assert.equal(await page.locator('#content-browser').getAttribute('data-mode'),'panes');
    assert.equal(await page.locator('#list-lessons').isVisible(),true);
    assert.equal(await page.locator('#list-assignments').isVisible(),true);
    const assignmentTop=await scroll('assignments');
    await page.locator('#list-lessons').hover();await page.mouse.wheel(0,200);
    await page.waitForFunction(()=>document.querySelector('#list-lessons').scrollTop>0);
    assert.equal(await scroll('assignments'),assignmentTop);
    assert.equal(await title(),'Introducing yourself');
    assert.equal(await page.locator('#main-content').evaluate(main=>main.scrollTop),0);
    await setScroll('lessons',100);await setScroll('assignments',150);
    await layout('Tabs');assert.equal(await scroll('assignments'),220);
    await page.getByRole('tab',{name:/Lessons/}).click();assert.equal(await scroll('lessons'),300);
    await layout('Stacked panes');assert.equal(await scroll('lessons'),100);assert.equal(await scroll('assignments'),150);
    const before=await page.locator('#list-assignments').evaluate(list=>list.clientHeight);
    await page.getByRole('button',{name:'Collapse lessons',exact:true}).click();
    assert.equal(await page.locator('#list-lessons').isVisible(),false);
    assert.ok(await page.locator('#list-assignments').evaluate(list=>list.clientHeight)>before);
    await page.getByRole('button',{name:'Collapse assignments',exact:true}).click();
    assert.equal(await page.locator('#list-lessons').isVisible(),true,'collapsing the other pane expands the first');
    await page.getByLabel('Lesson',{exact:true}).selectOption('greetings');
    assert.equal(await title(),'Everyday greetings');
    assert.equal(await page.locator('#list-lessons').isVisible(),true);
    await page.getByLabel('Class',{exact:true}).selectOption('asl201');
    await page.getByLabel('Unit',{exact:true}).selectOption('portfolio');
    await page.getByRole('button',{name:'Expand assignments',exact:true}).click();
    await page.locator('[data-submission-id="portfolio-one-0"]').click();
    await page.getByRole('button',{name:'Collapse assignments',exact:true}).click();
    await page.getByLabel('Assignment',{exact:true}).selectOption('portfolio-two');
    assert.equal(await page.locator('#list-assignments').isVisible(),true,'breadcrumb expands its collapsed pane');
    assert.equal(await page.locator('.content-card.selected').getAttribute('data-item-id'),'portfolio-two');
  });

  await t.test('keyboard tabs and next/previous navigation stay synchronized',async()=>{
    await reset();const lessonsTab=page.getByRole('tab',{name:/Lessons/});
    await lessonsTab.focus();await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('tab',{name:/Assignments/}).getAttribute('aria-selected'),'true');
    assert.equal(await title(),'Introducing yourself');
    await page.keyboard.press('Home');assert.equal(await lessonsTab.getAttribute('aria-selected'),'true');
    await page.getByRole('button',{name:'Next lesson',exact:true}).click();
    assert.equal(await title(),'Everyday greetings');
    assert.equal(await page.getByLabel('Lesson',{exact:true}).inputValue(),'greetings');
    await page.getByRole('button',{name:'Previous lesson',exact:true}).click();
    assert.equal(await title(),'Introducing yourself');
    await setScroll('lessons',260);
    await page.getByRole('button',{name:'Hide content browser',exact:true}).click();
    assert.equal(await page.locator('#content-browser').isVisible(),false);
    await page.getByRole('button',{name:'Show content browser',exact:true}).click();
    assert.equal(await page.locator('#content-browser').isVisible(),true);
    assert.equal(await scroll('lessons'),260,'hiding and showing the browser preserves its list position');
  });

  await t.test('desktop and mobile layouts fit the viewport and produce review screenshots',async()=>{
    await reset();await mkdir(resolve('test-results'),{recursive:true});
    await page.screenshot({path:resolve('test-results/sidebar-mockup-tabs.png'),fullPage:true});
    await layout('Stacked panes');
    await page.screenshot({path:resolve('test-results/sidebar-mockup-panes.png'),fullPage:true});
    for (const width of [800,390,320]) {
      await page.setViewportSize({width,height:900});
      await page.waitForFunction(()=>document.querySelector('#content-browser').dataset.mode==='tabs');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no document overflow at '+width+'px');
      assert.equal(await page.locator('#section-assignments').isVisible(),false);
      await page.getByRole('tab',{name:/Assignments/}).click();
      assert.equal(await title(),'Introducing yourself');
      await page.getByRole('tab',{name:/Lessons/}).click();
      if (width===390) await page.screenshot({path:resolve('test-results/sidebar-mockup-mobile.png'),fullPage:true});
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.waitForFunction(()=>document.querySelector('#content-browser').dataset.mode==='panes');
    assert.equal(await page.getByRole('button',{name:'Stacked panes',exact:true}).getAttribute('aria-pressed'),'true');
  });
  assert.deepEqual(errors,[],'no browser runtime errors');
});
