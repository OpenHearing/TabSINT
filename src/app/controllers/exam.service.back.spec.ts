import { TestBed } from '@angular/core/testing';
import { ExamService } from './exam.service';
import { ResultsService } from './results.service';
import { ResultsModel } from '../models/results/results-model.service';
import { ProtocolModel } from '../models/protocol/protocol-model.service';
import { StateModel } from '../models/state/state.service';
import { Notifications } from '../services/notifications.service';
import { Logger } from '../services/logger.service';
import { DevicesService } from '../services/devices/devices.service';
import { AudioService } from '../services/audio.service';
import { ProtocolStack } from '../models/protocol/protocol-stack';
import { CurrentResults, ExamResults } from '../models/results/results.interface';
import { PageInterface } from '../models/page/page.interface';
import { ProtocolSchemaInterface } from '../interfaces/protocol-schema.interface';
import { of } from 'rxjs';

/**
 * Back navigation across a follow-on into another sub-protocol, using the real results and state
 * models so the recorded responses can be checked.
 *
 * Protocol layout (the same shape as the tympan-example MEMR menu):
 *   root -> MainMenu: [menu]  --(A)--> SectionA: [pageA, back to MainMenu]
 *                             --(B)--> SectionB: [pageB]
 */
describe('ExamService back navigation', () => {
  let examService: ExamService;
  let resultsModel: ResultsModel;
  let stateModel: StateModel;

  const root = { protocolId: 'root', pages: [{ reference: 'MainMenu' }] } as unknown as ProtocolSchemaInterface;
  const dictionary = {
    MainMenu: {
      protocolId: 'MainMenu',
      pages: [
        {
          id: 'menu',
          responseArea: { type: 'multipleChoiceResponseArea', choices: [{ id: 'A' }, { id: 'B' }] },
          followOns: [
            { conditional: "result.response=='A'", target: { reference: 'SectionA' } },
            { conditional: "result.response=='B'", target: { reference: 'SectionB' } },
          ],
        },
      ],
    },
    SectionA: {
      protocolId: 'SectionA',
      pages: [{ id: 'pageA', enableBackButton: true, responseArea: { type: 'textboxResponseArea' } }, { reference: 'MainMenu' }],
    },
    SectionB: {
      protocolId: 'SectionB',
      pages: [{ id: 'pageB', responseArea: { type: 'textboxResponseArea' } }],
    },
  };

  const currentPageId = () => resultsModel.getResults().currentPage.pageId;
  const responses = () => resultsModel.getResults().currentExam.responses;

  /** Answer the page on screen and submit it. */
  async function answerAndSubmit(response: string): Promise<void> {
    resultsModel.updateCurrentPage({ response });
    await examService.submit();
  }

  beforeEach(() => {
    const protocolStack = new ProtocolStack();
    const protocolModel = jasmine.createSpyObj<ProtocolModel>('ProtocolModel', ['getProtocolModel']);
    protocolModel.getProtocolModel.and.returnValue({
      activeProtocol: root,
      activeProtocolStack: protocolStack,
      activeProtocolDictionary: dictionary,
    } as unknown as ReturnType<ProtocolModel['getProtocolModel']>);

    // A results service that records into the real ResultsModel without touching storage.
    const resultsService = {
      initializeExamResults: () => resultsModel.setCurrentExam({ responses: [], flags: {} } as unknown as ExamResults),
      initializePageResults: (page: PageInterface) =>
        resultsModel.setCurrentPage({ pageId: page.id, response: '', responseArea: page.responseArea?.type, page } as CurrentResults),
      pushResults: (result: CurrentResults) => resultsModel.pushResponse(result),
      save: () => Promise.resolve(),
    };
    const notifications = jasmine.createSpyObj<Notifications>('Notifications', ['alert']);
    notifications.alert.and.returnValue(of('OK'));

    TestBed.configureTestingModule({
      providers: [
        ExamService,
        { provide: ResultsService, useValue: resultsService },
        { provide: ProtocolModel, useValue: protocolModel },
        { provide: Notifications, useValue: notifications },
        { provide: Logger, useValue: jasmine.createSpyObj('Logger', ['debug', 'error', 'warning']) },
        { provide: DevicesService, useValue: jasmine.createSpyObj('DevicesService', ['getDeviceIdOrDefault', 'abortExams']) },
        { provide: AudioService, useValue: jasmine.createSpyObj('AudioService', ['stopAudio', 'playWav', 'setSystemVolume']) },
      ],
    });

    examService = TestBed.inject(ExamService);
    resultsModel = TestBed.inject(ResultsModel);
    stateModel = TestBed.inject(StateModel);
  });

  it('cannot go back from the first page', async () => {
    await examService.begin();

    expect(currentPageId()).toBe('menu');
    expect(examService.canGoBackDefault()).toBeFalse();
    expect(stateModel.getState().canGoBack()).toBeFalse();

    await examService.back();
    expect(currentPageId()).toBe('menu');
    expect(responses().length).toBe(0);
  });

  it('returns to the menu, keeps a full record, and follows the new choice', async () => {
    await examService.begin();
    await answerAndSubmit('A');

    expect(currentPageId()).toBe('pageA');
    expect(stateModel.getState().canGoBack()).toBeTrue();

    await examService.back();

    expect(currentPageId()).toBe('menu');
    // Nothing is removed: the wrong pick and the page left with Back are both recorded.
    expect(responses().map(r => [r.pageId, r.response, r.wentBack])).toEqual([
      ['menu', 'A', undefined],
      ['pageA', '', true],
    ]);
    expect(stateModel.getState().canGoBack()).toBeFalse();

    await answerAndSubmit('B');

    expect(currentPageId()).toBe('pageB');
    expect(responses().map(r => r.pageId)).toEqual(['menu', 'pageA', 'menu']);
  });

  it('still reaches the rest of the section after going back and choosing the same option again', async () => {
    await examService.begin();
    await answerAndSubmit('A');
    await examService.back();
    await answerAndSubmit('A');

    expect(currentPageId()).toBe('pageA');
    // Finishing the section follows its reference back to the menu, exactly once.
    await answerAndSubmit('done');
    expect(currentPageId()).toBe('menu');
  });

  it('clears the history when the exam is reset', async () => {
    await examService.begin();
    await answerAndSubmit('A');
    expect(examService.canGoBackDefault()).toBeTrue();

    await examService.reset();
    expect(examService.canGoBackDefault()).toBeFalse();
  });
});
