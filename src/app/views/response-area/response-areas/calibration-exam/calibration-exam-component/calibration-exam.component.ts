import { Component, OnInit, OnDestroy, ViewChild, EventEmitter, Output, inject } from '@angular/core';
import { PageModel } from '../../../../../models/page/page.service';
import { Subscription } from 'rxjs';
import { CalibrationExamInterface, CalibrationNavigationEntry, EarData } from './calibration-exam.interface';
import { PageInterface } from '../../../../../models/page/page.interface';
import { DevicesService } from '../../../../../services/devices/devices.service';
import { Logger } from '../../../../../services/logger.service';
import { ResultsModel } from '../../../../../models/results/results-model.service';
import { CurrentResults, ResultsInterface } from '../../../../../models/results/results.interface';
import { ExamService } from '../../../../../controllers/exam.service';
import { MaxOutputScreenComponent } from '../max-output-screen/max-output-screen.component';
import { ButtonTextService } from '../../../../../controllers/button-text.service';
import { CalibrationResultsViewerComponent } from '../calibration-results-viewer/calibration-results-viewer.component';
import { CalibrationScreenComponent } from '../calibration-screen/calibration-screen.component';
import { calibrationExamSchema } from '../../../../../../schema/response-areas/calibration-exam.schema';
import { IDevice } from '../../../../../interfaces/devices/device.interface';
import { DeviceType } from '../../../../../utilities/constants';
import { StateModel } from '../../../../../models/state/state.service';

@Component({
  selector: 'app-calibration-exam',
  templateUrl: './calibration-exam.component.html',
  styleUrls: ['./calibration-exam.component.css'],
})
export class CalibrationExamComponent implements OnInit, OnDestroy {
  private readonly logger = inject(Logger);
  private readonly devicesService = inject(DevicesService);
  private readonly examService = inject(ExamService);
  private readonly pageModel = inject(PageModel);
  private readonly resultsModel = inject(ResultsModel);
  private readonly buttonTextService = inject(ButtonTextService);
  private readonly stateModel = inject(StateModel);

  @ViewChild(CalibrationResultsViewerComponent) resultsViewer!: CalibrationResultsViewerComponent;
  @ViewChild(MaxOutputScreenComponent) maxOutputScreen!: MaxOutputScreenComponent;
  @ViewChild(CalibrationScreenComponent) calibrationScreen!: CalibrationScreenComponent;
  @Output() buttonTextChange = new EventEmitter<string>();
  allowableDevices = [DeviceType.Tympan];
  showSkipButton: boolean = false;
  frequencies: number[] = [];
  targetLevels: number[] = [];
  currentStep: string = 'calibration';
  currentFrequencyIndex: number = 0;
  currentFrequency: number = 0;
  targetLevel: number = 0;
  calFactor: number = -40;
  pageSubscription: Subscription | undefined;
  resultsSubscription: Subscription | undefined;
  devicesSubscription: Subscription | undefined;
  deviceId: string | undefined;
  device: IDevice | undefined;
  earCup: string = 'Left';
  isPlaying: boolean = false;
  leftEarData: Record<number, EarData> = {};
  rightEarData: Record<number, EarData> = {};
  results: ResultsInterface;
  showResults: boolean = calibrationExamSchema.properties.showResults.default;
  navigationHistory: CalibrationNavigationEntry[] = [];
  userInput: number | null = null;
  poppedHistory: CalibrationNavigationEntry[] = [];
  batchFrequencies: boolean = calibrationExamSchema.properties.batchFrequencies.default;
  /** The calibration results this component added to the exam, replaced in place on each later save. */
  private savedResults: CurrentResults | undefined;

  constructor() {
    this.results = this.resultsModel.getResults();
    // Back steps through earlier calibration screens; from the first screen it returns to the previous page.
    this.stateModel.updateState({ canGoBack: () => this.navigationHistory.length > 0 || this.examService.canGoBackDefault() });
    this.examService.submit = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.nextStep();
      }
    };
    this.examService.back = async () => {
      if (await this.devicesService.isDeviceMessagePending(this.deviceId)) {
        return;
      }
      if (this.navigationHistory.length > 0) {
        await this.previousStep();
      } else {
        await this.examService.backDefault();
      }
    };
    this.examService.reset = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.examService.resetDefault();
      }
    };
    this.examService.submitPartial = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.examService.submitPartialDefault();
      }
    };
    this.examService.navigateToTarget = async subProtocolId => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.examService.navigateToTargetDefault(subProtocolId);
      }
    };
  }

  ngOnInit(): void {
    this.resultsSubscription = this.resultsModel.resultsSubject.subscribe(updatedResults => {
      this.results = updatedResults;
    });
    this.pageSubscription = this.pageModel.currentPageObservable.subscribe(async (updatedPage: PageInterface) => {
      if (updatedPage?.responseArea?.type === 'calibrationResponseArea') {
        const calibrationResponse = updatedPage?.responseArea as CalibrationExamInterface;
        if (calibrationResponse) {
          this.frequencies = calibrationResponse.frequencies ?? [500, 1000, 2000];
          this.targetLevels = calibrationResponse.targetLevels ?? [60, 70, 80];
          this.batchFrequencies = calibrationResponse.batchFrequencies ?? this.batchFrequencies;
          this.initializeEarData();
          this.updateFrequencyAndTargetLevel();
          this.showResults = calibrationResponse.showResults ?? this.showResults;
          await this.setupDevice(calibrationResponse);
        }
      }
    });
    this.resultsModel.updateCurrentExam({ responses: [] });
    this.updateButtonLabel();
  }

  ngOnDestroy(): void {
    this.asyncNgOnDestroy();
    this.examService.submit = this.examService.submitDefault.bind(this.examService);
    this.examService.reset = this.examService.resetDefault.bind(this.examService);
    this.examService.submitPartial = this.examService.submitPartialDefault.bind(this.examService);
    this.examService.navigateToTarget = this.examService.navigateToTargetDefault.bind(this.examService);
    this.examService.back = this.examService.backDefault.bind(this.examService);
    this.buttonTextService.updateButtonText('Submit');

    this.pageSubscription?.unsubscribe();
    this.resultsSubscription?.unsubscribe();
    this.devicesSubscription?.unsubscribe();
  }

  /**
   * Function to be called by ngOnDestroy to handle any asynchronous operations.
   */
  private async asyncNgOnDestroy(): Promise<void> {
    this.isPlaying = false;
    await this.stopTone();
    await this.devicesService.abortExams(this.deviceId!);
  }

  private async setupDevice(updatedResponseArea: CalibrationExamInterface) {
    this.deviceId = await this.devicesService.confirmSingleDeviceId(updatedResponseArea.tabsintId, this.allowableDevices);
    if (this.deviceId === undefined) {
      return;
    }
    this.devicesSubscription = this.devicesService.getDeviceById$(this.deviceId).subscribe(device => (this.device = device));
    if (await this.devicesService.isDeviceMessagePending(this.deviceId, false)) {
      await this.devicesService.deviceMessagePendingError();
      this.logger.error('Error setting up HNCalibration exam: Device message pending');
    } else {
      await this.devicesService.queueExam(this.deviceId, 'HNCalibration', { OutputChannel: this.earCup == 'Left' ? 'HPL0' : 'HPR0' });
    }
  }

  async adjustCalFactor(amount: number): Promise<void> {
    this.calFactor += amount;
    if (this.isPlaying) {
      await this.playTone(this.calFactor);
    }
    this.updateCalibrationData(this.currentFrequency, this.calFactor, null, null);
  }

  async togglePlay(): Promise<void> {
    this.isPlaying = !this.isPlaying;
    if (this.isPlaying) {
      if (this.currentStep === 'max-output') {
        await this.playTone(0);
      } else {
        await this.playTone(this.calFactor);
      }
    } else {
      await this.stopTone();
    }
  }

  updateButtonLabel(): void {
    if (this.currentStep === 'finished') {
      this.buttonTextService.updateButtonText('Finish Calibration');
    } else {
      this.buttonTextService.updateButtonText('Submit');
    }
  }

  async nextStep(): Promise<void> {
    const entry: CalibrationNavigationEntry = {
      step: this.currentStep,
      frequencyIndex: this.currentFrequencyIndex,
      earCup: this.earCup,
    };

    let advanced: boolean;
    switch (this.currentStep) {
      case 'calibration':
        advanced = await this.handleCalibrationStep();
        break;
      case 'max-output':
        advanced = await this.handleMaxOutputStep();
        break;
      default:
        this.logger.error(`Unknown step: ${this.currentStep}`);
        return;
    }
    // Only record steps the user actually left: a failed validation keeps them on the same screen,
    // and recording it would make Back return to that same screen.
    if (!advanced) {
      return;
    }
    this.navigationHistory.push(entry);

    this.updateFrequencyAndTargetLevel();
    this.updateUserInputBasedOnStep();
    this.updateButtonLabel();

    // The current step has now been updated, adjust tone as needed
    if (this.isPlaying) {
      if (this.currentStep === 'calibration') {
        await this.playTone(this.calFactor);
      } else if (this.currentStep === 'max-output') {
        await this.playTone(0);
      } else {
        await this.stopTone();
      }
    }
  }

  /**
   * Submit the current calibration factor and move to the next step.
   * @returns Whether the input was valid and the exam advanced.
   */
  private async handleCalibrationStep(): Promise<boolean> {
    const isValid = this.calibrationScreen?.validateAndProceed();
    if (!isValid) {
      return false;
    }
    await this.sendExamSubmission('CalibrationFactor');

    if (this.batchFrequencies) {
      if (this.currentFrequencyIndex < this.frequencies.length - 1) {
        this.currentFrequencyIndex++;
        this.currentStep = 'calibration';
      } else {
        this.currentFrequencyIndex = 0;
        this.currentStep = 'max-output';
      }
    } else {
      this.currentStep = 'max-output';
    }
    return true;
  }

  /**
   * Submit the current maximum output level and move to the next step.
   * @returns Whether the input was valid and the exam advanced.
   */
  private async handleMaxOutputStep(): Promise<boolean> {
    const isValid = this.maxOutputScreen?.validateAndProceed();
    if (!isValid) {
      return false;
    }
    await this.sendExamSubmission('MaximumOutputLevel');

    const nextStep = this.batchFrequencies ? 'max-output' : 'calibration';
    if (this.currentFrequencyIndex < this.frequencies.length - 1) {
      this.currentFrequencyIndex++;
      this.currentStep = nextStep;
    } else {
      await this.handleNextEarOrFinish();
    }
    return true;
  }

  async handleEntryClicked(entry: { frequency: string; ear: string; step: string }): Promise<void> {
    this.showSkipButton = true;
    const frequencyIndex = this.frequencies.indexOf(+entry.frequency);
    if (frequencyIndex === -1) {
      this.logger.error(`Frequency ${entry.frequency} not found in frequencies array.`);
      return;
    }
    this.currentStep = entry.step;
    this.currentFrequency = +entry.frequency;
    this.earCup = entry.ear;
    this.currentFrequencyIndex = frequencyIndex;
    await this.requeueExamForCurrentEar();
    this.updateUserInputBasedOnStep();
    this.updateButtonLabel();
    while (this.navigationHistory.length > 0) {
      const lastEntry = this.navigationHistory[this.navigationHistory.length - 1];
      if (lastEntry.frequencyIndex === this.currentFrequencyIndex && lastEntry.earCup === this.earCup && lastEntry.step === entry.step) {
        const element = this.navigationHistory.pop()!;
        this.poppedHistory.push(element);
        break;
      }
      this.poppedHistory.push(this.navigationHistory.pop()!); // Store popped entries
    }
    this.examService.submit = async () => {
      if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
        this.nextStep();
      }
    };
  }

  async previousStep(): Promise<void> {
    if (this.navigationHistory.length === 0) return;

    const previousState = this.navigationHistory.pop()!;
    // While editing an entry picked from the results viewer, keep what Back removes so that
    // "Skip to Results" can put it back.
    if (this.showSkipButton) {
      this.poppedHistory.push(previousState);
    }

    // Compare against the current step and ear before restoring the previous ones.
    const wasFinished = this.currentStep === 'finished';
    const earChanged = previousState.earCup !== this.earCup;

    // Stop any tone before changing frequency or output channel.
    if (this.isPlaying) {
      this.isPlaying = false;
      await this.stopTone();
    }

    this.currentStep = previousState.step;
    this.currentFrequencyIndex = previousState.frequencyIndex;
    this.earCup = previousState.earCup;

    if (wasFinished) {
      // Leaving the results screen: Submit goes back to advancing calibration steps.
      this.examService.submit = async () => {
        if (!(await this.devicesService.isDeviceMessagePending(this.deviceId))) {
          this.nextStep();
        }
      };
    }
    // The device exam is tied to one output channel, so it must be re-queued for the restored ear.
    if (wasFinished || earChanged) {
      await this.requeueExamForCurrentEar();
    }

    this.updateFrequencyAndTargetLevel();
    this.updateUserInputBasedOnStep();
    this.updateButtonLabel();
  }

  /**
   * Abort the running HNCalibration exam and queue a new one on the current ear's output channel.
   */
  private async requeueExamForCurrentEar(): Promise<void> {
    await this.devicesService.abortExams(this.deviceId!);
    await this.devicesService.queueExam(this.deviceId!, 'HNCalibration', {
      OutputChannel: this.earCup === 'Left' ? 'HPL0' : 'HPR0',
    });
  }

  private updateUserInputBasedOnStep(): void {
    const currentEarData = this.earCup === 'Left' ? this.leftEarData : this.rightEarData;

    switch (this.currentStep) {
      case 'calibration':
        this.calFactor = currentEarData[this.currentFrequency]?.calFactor ?? this.calFactor;
        this.userInput = Number(currentEarData[this.currentFrequency]?.measurement) || null;
        break;
      case 'max-output':
        this.userInput = Number(currentEarData[this.currentFrequency]?.maxOutput) || null;
        break;
    }
  }

  async skip(): Promise<void> {
    this.showSkipButton = false;
    this.saveResults();
    let restoredEntries = this.poppedHistory.filter(
      poppedEntry =>
        !this.navigationHistory.some(
          navEntry =>
            navEntry.frequencyIndex === poppedEntry.frequencyIndex && navEntry.earCup === poppedEntry.earCup && navEntry.step === poppedEntry.step
        )
    );
    restoredEntries = restoredEntries.reverse();
    this.navigationHistory.push(...restoredEntries);
    this.poppedHistory = [];
    this.currentStep = 'finished';
    this.examService.submit = this.examService.submitDefault.bind(this.examService);
    this.updateButtonLabel();
    if (this.isPlaying) {
      this.togglePlay();
    }
    // let resp = await this.devicesService.abortExams(this.device!);
    await this.writeCalibrationResults();
  }

  handleMeasurementUpdate(measurement: number): void {
    this.updateCalibrationData(this.currentFrequency, this.calFactor, measurement, null);
  }

  handleMaxOutputUpdate(maxOutput: number): void {
    this.updateCalibrationData(this.currentFrequency, null, null, maxOutput);
  }

  private async handleNextEarOrFinish(): Promise<void> {
    if (this.currentFrequencyIndex < this.frequencies.length - 1) {
      this.currentFrequencyIndex++;
    } else if (this.earCup === 'Left') {
      this.earCup = 'Right';
      this.currentFrequencyIndex = 0;
      this.currentStep = 'calibration';
      this.isPlaying = false;
      await this.stopTone();
      await this.writeCalibrationResults();
      await this.requeueExamForCurrentEar();
    } else {
      this.isPlaying = false;
      await this.stopTone();
      this.currentStep = 'finished';
      // Reaching the end by stepping forward also ends any edit started from the results viewer.
      this.showSkipButton = false;
      this.poppedHistory = [];
      this.examService.submit = this.examService.submitDefault.bind(this.examService);
      this.saveResults();
      await this.writeCalibrationResults();
    }
  }

  private updateFrequencyAndTargetLevel(): void {
    this.currentFrequency = this.frequencies[this.currentFrequencyIndex];
    this.targetLevel = this.targetLevels[this.currentFrequencyIndex];
  }

  private initializeEarData(): void {
    this.frequencies.forEach(freq => {
      this.leftEarData[freq] = { calFactor: this.calFactor, measurement: '', maxOutput: '' };
      this.rightEarData[freq] = { calFactor: this.calFactor, measurement: '', maxOutput: '' };
    });
  }

  private updateCalibrationData(
    frequency: number,
    calFactor: number | null,
    measurement: number | null = null,
    maxOutput: number | null = null
  ): void {
    const currentEarData = this.earCup === 'Left' ? this.leftEarData : this.rightEarData;
    if (calFactor !== null) {
      currentEarData[frequency].calFactor = calFactor;
    }

    if (measurement !== null) {
      currentEarData[frequency].measurement = measurement;
    }

    if (maxOutput !== null) {
      currentEarData[frequency].maxOutput = maxOutput;
    }
  }

  private async playTone(requestedLevel: number) {
    const enableOutput = this.isPlaying;
    const examProperties = {
      F: this.currentFrequency,
      RequestedLevel: requestedLevel,
      EnableOutput: enableOutput,
    };
    await this.devicesService.examSubmission(this.deviceId!, examProperties);
  }

  private async sendExamSubmission(mode: 'MaximumOutputLevel' | 'CalibrationFactor'): Promise<void> {
    const level =
      mode === 'MaximumOutputLevel'
        ? this.getMaxOutputLevelForFrequency(this.currentFrequency)
        : this.getMeasuredLevelForFrequency(this.currentFrequency);
    const requestedLevel = mode === 'CalibrationFactor' ? this.calFactor : 0;
    const enableOutput = this.isPlaying;

    const examProperties = {
      F: this.currentFrequency,
      RequestedLevel: requestedLevel,
      EnableOutput: enableOutput,
      MeasuredLevel: level,
      Mode: mode,
    };

    await this.devicesService.examSubmission(this.deviceId!, examProperties);
  }

  private getMeasuredLevelForFrequency(currentFrequency: number) {
    const currentEarData = this.earCup === 'Left' ? this.leftEarData : this.rightEarData;
    return currentEarData[currentFrequency].measurement;
  }

  private getMaxOutputLevelForFrequency(currentFrequency: number) {
    const currentEarData = this.earCup === 'Left' ? this.leftEarData : this.rightEarData;
    return currentEarData[currentFrequency].maxOutput;
  }

  private async stopTone() {
    await this.devicesService.examSubmission(this.deviceId!, { EnableOutput: false });
  }

  private saveResults(): void {
    const calibrationResults = {
      leftEar: this.leftEarData,
      rightEar: this.rightEarData,
    };
    // Going back from the results screen and finishing again must update the saved entry, not add another.
    if (this.savedResults) {
      this.savedResults.response = JSON.stringify(calibrationResults);
      return;
    }
    this.savedResults = {
      pageId: 'calibration-results',
      response: JSON.stringify(calibrationResults),
      responseArea: 'calibrationExam',
      page: {},
    };

    this.results.currentExam.responses.push(this.savedResults);
  }

  private async writeCalibrationResults(): Promise<void> {
    const calibrationData = {
      WriteCalibration: true,
    };
    await this.devicesService.examSubmission(this.deviceId!, calibrationData);
  }
}
