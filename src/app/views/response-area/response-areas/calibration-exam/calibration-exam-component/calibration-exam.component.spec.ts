import { ComponentFixture, TestBed } from '@angular/core/testing';

import { CalibrationExamComponent } from './calibration-exam.component';
import { CalibrationScreenComponent } from '../calibration-screen/calibration-screen.component';
import { FormsModule } from '@angular/forms';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { DevicesService } from '../../../../../services/devices/devices.service';
import { ExamService } from '../../../../../controllers/exam.service';
import { PageModel } from '../../../../../models/page/page.service';
import { pageInterfaceDefaults } from '../../../../../utilities/defaults';
import { ResponseArea } from '../../../../../interfaces/page-definition.interface';
import { MaxOutputScreenComponent } from '../max-output-screen/max-output-screen.component';
import { StateModel } from '../../../../../models/state/state.service';
import { ResultsModel } from '../../../../../models/results/results-model.service';

describe('CalibrationExamComponent', () => {
  let component: CalibrationExamComponent;
  let fixture: ComponentFixture<CalibrationExamComponent>;
  let devicesService: jasmine.SpyObj<DevicesService>;
  let examService: jasmine.SpyObj<ExamService>;
  let pageModel: PageModel;

  beforeEach(async () => {
    devicesService = jasmine.createSpyObj<DevicesService>('DevicesService', [
      'confirmSingleDeviceId',
      'deviceNotFound',
      'abortExams',
      'examSubmission',
      'queueExam',
      'isDeviceMessagePending',
      'deviceMessagePendingError',
    ]);
    devicesService.confirmSingleDeviceId.and.resolveTo(undefined);
    devicesService.deviceNotFound.and.resolveTo(undefined);
    devicesService.abortExams.and.resolveTo(undefined);
    devicesService.examSubmission.and.resolveTo(undefined);
    devicesService.queueExam.and.resolveTo(undefined);
    devicesService.isDeviceMessagePending.and.resolveTo(false);

    examService = jasmine.createSpyObj<ExamService>('ExamService', [
      'submit',
      'submitDefault',
      'reset',
      'resetDefault',
      'submitPartial',
      'submitPartialDefault',
      'navigateToTarget',
      'navigateToTargetDefault',
      'back',
      'backDefault',
      'canGoBackDefault',
    ]);
    examService.canGoBackDefault.and.returnValue(false);

    await TestBed.configureTestingModule({
      declarations: [CalibrationExamComponent, CalibrationScreenComponent],
      imports: [
        FormsModule,
        TranslocoTestingModule.forRoot({ langs: { en: {} }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' }, preloadLangs: true }),
      ],
      providers: [
        { provide: DevicesService, useValue: devicesService },
        { provide: ExamService, useValue: examService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CalibrationExamComponent);
    component = fixture.componentInstance;
    pageModel = TestBed.inject(PageModel);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture?.destroy();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows results when the protocol omits showResults', async () => {
    pageModel.updatePage({
      ...pageInterfaceDefaults,
      id: 'calibration',
      responseArea: { type: 'calibrationResponseArea' } as ResponseArea,
    });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.showResults).toBeTrue();
  });

  it('hides results when the protocol turns showResults off', async () => {
    pageModel.updatePage({
      ...pageInterfaceDefaults,
      id: 'calibration',
      responseArea: { type: 'calibrationResponseArea', showResults: false } as ResponseArea,
    });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.showResults).toBeFalse();
  });

  describe('back navigation', () => {
    /** Load a one-frequency, non-batched calibration page: Left cal -> Left max -> Right cal -> Right max -> finished. */
    async function loadSingleFrequencyPage(): Promise<void> {
      pageModel.updatePage({
        ...pageInterfaceDefaults,
        id: 'calibration',
        responseArea: { type: 'calibrationResponseArea', frequencies: [500], targetLevels: [60], batchFrequencies: false } as ResponseArea,
      });
      fixture.detectChanges();
      await fixture.whenStable();
    }

    /** Replace the step screens so validation passes or fails without rendering them. */
    function stubScreens(valid: boolean): void {
      component.calibrationScreen = jasmine.createSpyObj<CalibrationScreenComponent>('CalibrationScreenComponent', {
        validateAndProceed: valid,
      });
      component.maxOutputScreen = jasmine.createSpyObj<MaxOutputScreenComponent>('MaxOutputScreenComponent', {
        validateAndProceed: valid,
      });
    }

    const canGoBack = () => TestBed.inject(StateModel).getState().canGoBack();

    it('disables Back on the first step and does not record a step that failed validation', async () => {
      await loadSingleFrequencyPage();
      expect(canGoBack()).toBeFalse();

      stubScreens(false);
      await component.nextStep();
      expect(component.navigationHistory.length).toBe(0);
      expect(canGoBack()).toBeFalse();

      stubScreens(true);
      await component.nextStep();
      expect(component.currentStep).toBe('max-output');
      expect(canGoBack()).toBeTrue();

      await component.previousStep();
      expect(component.currentStep).toBe('calibration');
      expect(canGoBack()).toBeFalse();
    });

    it('goes to the previous page when Back is pressed on the first calibration screen', async () => {
      await loadSingleFrequencyPage();
      examService.canGoBackDefault.and.returnValue(true);
      expect(canGoBack()).toBeTrue();

      await examService.back();
      expect(examService.backDefault).toHaveBeenCalled();
      expect(component.currentStep).toBe('calibration');
    });

    it('steps back within the exam, not to the previous page, once past the first screen', async () => {
      await loadSingleFrequencyPage();
      stubScreens(true);
      await component.nextStep();

      await examService.back();
      expect(examService.backDefault).not.toHaveBeenCalled();
      expect(component.currentStep).toBe('calibration');
    });

    it('re-queues the exam on the left channel when going back from the right ear', async () => {
      await loadSingleFrequencyPage();
      stubScreens(true);
      await component.nextStep(); // Left cal -> Left max
      await component.nextStep(); // Left max -> Right cal
      expect(component.earCup).toBe('Right');

      devicesService.queueExam.calls.reset();
      await component.previousStep();

      expect(component.earCup).toBe('Left');
      expect(component.currentStep).toBe('max-output');
      expect(devicesService.queueExam).toHaveBeenCalledOnceWith(undefined as unknown as string, 'HNCalibration', { OutputChannel: 'HPL0' });
    });

    it('keeps a single calibration result after going back from the results and finishing again', async () => {
      await loadSingleFrequencyPage();
      stubScreens(true);
      for (let i = 0; i < 4; i++) {
        await component.nextStep();
      }
      expect(component.currentStep).toBe('finished');

      await component.previousStep();
      expect(component.currentStep).toBe('max-output');
      expect(component.earCup).toBe('Right');
      await component.nextStep();
      expect(component.currentStep).toBe('finished');

      const calibrationResponses = TestBed.inject(ResultsModel)
        .getResults()
        .currentExam.responses.filter(response => response.responseArea === 'calibrationExam');
      expect(calibrationResponses.length).toBe(1);
    });
  });
});
