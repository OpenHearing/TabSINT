import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { FPLCalibrationExamComponent } from './fpl-calibration-exam.component';
import { DevicesService } from '../../../../../services/devices/devices.service';
import { ExamService } from '../../../../../controllers/exam.service';
import { StateModel } from '../../../../../models/state/state.service';

describe('FPLCalibrationExamComponent back button', () => {
  let component: FPLCalibrationExamComponent;
  let fixture: ComponentFixture<FPLCalibrationExamComponent>;
  let devicesService: jasmine.SpyObj<DevicesService>;
  let examService: jasmine.SpyObj<ExamService>;

  const canGoBack = () => TestBed.inject(StateModel).getState().canGoBack();

  beforeEach(async () => {
    devicesService = jasmine.createSpyObj<DevicesService>('DevicesService', [
      'confirmSingleDeviceId',
      'deviceNotFound',
      'abortExams',
      'queueExam',
      'requestResults',
      'isDeviceMessagePending',
      'getDeviceById$',
    ]);
    devicesService.confirmSingleDeviceId.and.resolveTo(undefined);
    devicesService.abortExams.and.resolveTo(undefined);
    devicesService.isDeviceMessagePending.and.resolveTo(false);

    examService = jasmine.createSpyObj<ExamService>('ExamService', [
      'submitDefault',
      'resetDefault',
      'submitPartialDefault',
      'navigateToTargetDefault',
      'backDefault',
      'canGoBackDefault',
    ]);
    examService.backDefault.and.resolveTo(undefined);
    examService.canGoBackDefault.and.returnValue(true);

    await TestBed.configureTestingModule({
      declarations: [FPLCalibrationExamComponent],
      imports: [
        TranslocoTestingModule.forRoot({ langs: { en: {} }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' }, preloadLangs: true }),
      ],
      providers: [
        { provide: DevicesService, useValue: devicesService },
        { provide: ExamService, useValue: examService },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(FPLCalibrationExamComponent);
    component = fixture.componentInstance;
    component.outputChannels = ['HPL0', 'HPR0'];
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture?.destroy();
  });

  it('goes to the previous page when Back is pressed on the landing screen', async () => {
    expect(component.currentStep).toBe('landing');
    expect(canGoBack()).toBeTrue();

    await examService.back();
    expect(examService.backDefault).toHaveBeenCalled();
  });

  it('disables Back on the landing screen when there is no earlier page', async () => {
    examService.canGoBackDefault.and.returnValue(false);
    expect(canGoBack()).toBeFalse();

    await examService.back();
    expect(examService.backDefault).not.toHaveBeenCalled();
  });

  it('steps back through output channels, then to the landing screen', async () => {
    await examService.submit(); // landing -> first channel
    await examService.submit(); // first channel -> second channel
    expect(component.currentStep).toBe('calibration');
    expect(component.outputChannel).toBe('HPR0');

    await examService.back();
    expect(component.currentStep).toBe('calibration');
    expect(component.outputChannel).toBe('HPL0');

    await examService.back();
    expect(component.currentStep).toBe('landing');
    expect(examService.backDefault).not.toHaveBeenCalled();
    expect(TestBed.inject(StateModel).getState().isSubmittable).toBeTrue();

    // Begin again starts on the first channel.
    await examService.submit();
    expect(component.currentStep).toBe('calibration');
    expect(component.outputChannel).toBe('HPL0');
  });

  it('disables Back while a sweep is running', async () => {
    await examService.submit(); // landing -> first channel
    component.isSweepRunning = true;
    expect(canGoBack()).toBeFalse();

    await examService.back();
    expect(component.currentStep).toBe('calibration');
    expect(examService.backDefault).not.toHaveBeenCalled();
  });
});
